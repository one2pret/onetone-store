import { and, eq, gte, isNull, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import {
  users, cartItems, orders, orderItems, shippings, orderStatusLogs, invoices,
  products, productVariants, inventoryLocations, inventoryBalances, inventoryMovements,
  userVouchers, affiliateClicks,
} from '@/lib/db/schema';
import { createInvoice, expireInvoice } from '@/lib/xendit';
import {
  debitCheckoutMembershipPoints, restoreCheckoutMembershipPoints, type CheckoutTransaction,
} from './transactional-membership-points';

/**
 * CHK-ATOM-001: atomic commit for the LEGACY checkout paths
 * (web server action `createOrder` and `POST /api/orders`).
 *
 * The callers keep their existing validation and price calculation. Every
 * write that makes an order exist (order row, voucher reservation, points
 * debit, affiliate click conversion, items, shipping, stock, cart clear)
 * happens here in ONE database transaction: if any step fails, nothing is
 * written. Xendit is never called inside the transaction.
 *
 * After commit, `issueLegacyOrderInvoice` creates the Xendit invoice. If the
 * invoice or its local row cannot be created, the order is voided in a second
 * transaction (stock, voucher, points, affiliate click and cart restored) and
 * the caller must report a failure, never a successful checkout.
 */

export class LegacyCheckoutRejected extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = 'LegacyCheckoutRejected';
  }
}

export type LegacyCheckoutLine = {
  productId: number;
  variantId: number | null;
  quantity: number;
  productName: string;
  productImage: string | null;
  variantLabel: string | null;
  unitPrice: number;
  regularPrice: number;
  productDiscountAmount: number;
};

export type LegacyOrderCommitInput = {
  userId: number;
  orderNumber: string;
  order: {
    storeId?: number | null;
    voucherId?: number | null;
    subtotal: number;
    discountAmount?: number;
    pointsRedeemed?: number;
    shippingCost: number;
    total: number;
    affiliateId?: number | null;
    affiliateCode?: string | null;
    affiliateLinkId?: number | null;
    affiliateClickId?: number | null;
    shippingName: string;
    shippingPhone: string;
    shippingAddress: string;
    notes?: string | null;
  };
  lines: LegacyCheckoutLine[];
  shipping: {
    recipientName: string;
    phone: string;
    address: string;
    addressDetail: string | null;
    latitude: string | null;
    longitude: string | null;
    courierName: string;
    courierCompany: string;
    courierType: string;
    price: number;
  };
  /** user_vouchers grant to reserve for this order (web checkout only). */
  userVoucherId?: number | null;
  /** Exact membership points debit (web checkout only). */
  pointsDebit?: { membershipId: number; points: number } | null;
  now?: Date;
};

export const LEGACY_INVOICE_FAILED_CODE = 'PAYMENT_INVOICE_FAILED';
export const LEGACY_INVOICE_FAILED_MESSAGE =
  'Pembayaran belum bisa dibuat. Pesanan dibatalkan dan isi keranjang dikembalikan. Silakan coba lagi.';
export const LEGACY_INVOICE_FAILED_PENDING_MESSAGE =
  'Pembayaran belum bisa dibuat. Buka Pesanan Saya untuk mencoba bayar lagi.';

type CartKey = string;
function cartKey(productId: number, variantId: number | null): CartKey {
  return `${productId}:${variantId ?? '-'}`;
}

function sameCart(
  locked: Array<{ productId: number; variantId: number | null; quantity: number | null }>,
  lines: LegacyCheckoutLine[],
): boolean {
  const sum = (entries: Array<{ productId: number; variantId: number | null; quantity: number }>) => {
    const map = new Map<CartKey, number>();
    for (const entry of entries) {
      const key = cartKey(entry.productId, entry.variantId);
      map.set(key, (map.get(key) ?? 0) + entry.quantity);
    }
    return map;
  };
  const a = sum(locked.map(row => ({ productId: row.productId, variantId: row.variantId, quantity: row.quantity ?? 1 })));
  const b = sum(lines);
  if (a.size !== b.size) return false;
  for (const [key, quantity] of a) {
    if (b.get(key) !== quantity) return false;
  }
  return true;
}

function assertLines(lines: LegacyCheckoutLine[]) {
  if (lines.length === 0) throw new LegacyCheckoutRejected(422, 'Keranjang kosong', 'CART_EMPTY');
  for (const line of lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
      throw new LegacyCheckoutRejected(422, 'Jumlah produk tidak valid', 'INVALID_QUANTITY');
    }
  }
}

async function loadOnlineLocationId(tx: CheckoutTransaction): Promise<number> {
  const [location] = await tx.select({ id: inventoryLocations.id }).from(inventoryLocations)
    .where(and(eq(inventoryLocations.isOnlineDefault, true), eq(inventoryLocations.isActive, true)))
    .limit(1);
  if (!location) {
    throw new LegacyCheckoutRejected(422, 'Gudang online default tidak ditemukan', 'NO_ONLINE_LOCATION');
  }
  return location.id;
}

function balanceCondition(locationId: number, productId: number, variantId: number | null) {
  return and(
    eq(inventoryBalances.locationId, locationId),
    eq(inventoryBalances.productId, productId),
    variantId === null ? isNull(inventoryBalances.variantId) : eq(inventoryBalances.variantId, variantId),
  );
}

/** Conditional stock debit: never goes below reserved/zero; any miss rolls back the whole order. */
async function debitStock(tx: CheckoutTransaction, locationId: number, line: LegacyCheckoutLine, orderId: number) {
  const [balance] = await tx.select().from(inventoryBalances)
    .where(balanceCondition(locationId, line.productId, line.variantId)).for('update').limit(1);
  if (!balance) {
    throw new LegacyCheckoutRejected(409, `Saldo stok ${line.productName} belum tersedia`, 'STOCK_BALANCE_MISSING');
  }
  if (balance.quantity - line.quantity < balance.reserved) {
    throw new LegacyCheckoutRejected(409, `Stok ${line.productName} tidak mencukupi`, 'STOCK_INSUFFICIENT');
  }
  const [balanceUpdate] = await tx.update(inventoryBalances)
    .set({ quantity: sql`${inventoryBalances.quantity} - ${line.quantity}` })
    .where(and(
      eq(inventoryBalances.id, balance.id),
      gte(sql`${inventoryBalances.quantity} - ${inventoryBalances.reserved}`, line.quantity),
    ));
  if (balanceUpdate.affectedRows !== 1) {
    throw new LegacyCheckoutRejected(409, `Stok ${line.productName} berubah. Ulangi checkout.`, 'STOCK_CHANGED');
  }

  if (line.variantId !== null) {
    const [variantUpdate] = await tx.update(productVariants)
      .set({ stock: sql`${productVariants.stock} - ${line.quantity}` })
      .where(and(eq(productVariants.id, line.variantId), gte(productVariants.stock, line.quantity)));
    if (variantUpdate.affectedRows !== 1) {
      throw new LegacyCheckoutRejected(409, `Stok ${line.productName} tidak mencukupi`, 'STOCK_INSUFFICIENT');
    }
  } else {
    const [productUpdate] = await tx.update(products)
      .set({ stock: sql`${products.stock} - ${line.quantity}` })
      .where(and(eq(products.id, line.productId), gte(products.stock, line.quantity)));
    if (productUpdate.affectedRows !== 1) {
      throw new LegacyCheckoutRejected(409, `Stok ${line.productName} tidak mencukupi`, 'STOCK_INSUFFICIENT');
    }
  }

  await tx.insert(inventoryMovements).values({
    locationId, productId: line.productId, variantId: line.variantId,
    quantityDelta: -line.quantity, balanceAfter: balance.quantity - line.quantity,
    type: 'online_sale', referenceType: 'order', referenceId: orderId,
  });
}

/** Writes the whole legacy order in one transaction. Throws (and writes nothing) on any failure. */
export async function commitLegacyOrderAtomically(input: LegacyOrderCommitInput): Promise<{ orderId: number }> {
  assertLines(input.lines);
  const now = input.now ?? new Date();

  return db.transaction(async tx => {
    // Serialize concurrent checkouts of the same account (double submit).
    const [lockedUser] = await tx.select({ id: users.id }).from(users)
      .where(eq(users.id, input.userId)).for('update');
    if (!lockedUser) throw new LegacyCheckoutRejected(401, 'Akun tidak ditemukan', 'USER_NOT_FOUND');

    // The cart priced by the caller must still be the cart being cleared.
    const lockedCart = await tx.select({
      productId: cartItems.productId, variantId: cartItems.variantId, quantity: cartItems.quantity,
    }).from(cartItems).where(eq(cartItems.userId, input.userId)).for('update');
    if (lockedCart.length === 0) {
      throw new LegacyCheckoutRejected(409, 'Keranjang kosong atau pesanan sudah dibuat', 'CART_EMPTY');
    }
    if (!sameCart(lockedCart, input.lines)) {
      throw new LegacyCheckoutRejected(409, 'Isi keranjang berubah. Muat ulang checkout.', 'CART_CHANGED');
    }

    const locationId = await loadOnlineLocationId(tx);

    const o = input.order;
    const [inserted] = await tx.insert(orders).values({
      userId: input.userId,
      storeId: o.storeId ?? null,
      voucherId: o.voucherId ?? null,
      orderNumber: input.orderNumber,
      status: 'waiting_payment',
      subtotal: String(o.subtotal),
      discountAmount: String(o.discountAmount ?? 0),
      pointsRedeemed: o.pointsRedeemed ?? 0,
      shippingCost: String(o.shippingCost),
      total: String(o.total),
      affiliateId: o.affiliateId ?? null,
      affiliateCode: o.affiliateCode ?? null,
      affiliateLinkId: o.affiliateLinkId ?? null,
      affiliateClickId: o.affiliateClickId ?? null,
      willExpiredAt: sql`NOW() + INTERVAL 24 HOUR`,
      shippingName: o.shippingName,
      shippingPhone: o.shippingPhone,
      shippingAddress: o.shippingAddress,
      notes: o.notes || null,
    });
    const orderId = Number(inserted.insertId);

    if (input.userVoucherId) {
      const [reservation] = await tx.update(userVouchers).set({
        status: 'reserved', reservedOrderId: orderId, reservedAt: now,
      }).where(and(
        eq(userVouchers.id, input.userVoucherId),
        eq(userVouchers.userId, input.userId),
        eq(userVouchers.status, 'available'),
      ));
      if (reservation.affectedRows !== 1) {
        throw new LegacyCheckoutRejected(409,
          'Voucher sedang digunakan pada pesanan lain. Muat ulang checkout.', 'VOUCHER_RESERVATION_CONFLICT');
      }
    }

    if (input.pointsDebit && input.pointsDebit.points > 0) {
      try {
        await debitCheckoutMembershipPoints(tx, {
          membershipId: input.pointsDebit.membershipId, orderId, points: input.pointsDebit.points,
        });
      } catch {
        throw new LegacyCheckoutRejected(409, 'Poin tidak cukup atau berubah. Muat ulang checkout.', 'POINTS_CHANGED');
      }
    }

    if (o.affiliateClickId) {
      await tx.update(affiliateClicks)
        .set({ convertedOrderId: orderId, convertedAt: now })
        .where(eq(affiliateClicks.id, o.affiliateClickId));
    }

    await tx.insert(orderItems).values(input.lines.map(line => ({
      orderId,
      productId: line.productId,
      variantId: line.variantId,
      productName: line.productName,
      productImage: line.productImage,
      variantLabel: line.variantLabel,
      price: String(line.unitPrice),
      regularPrice: String(line.regularPrice),
      productDiscountAmount: String(line.productDiscountAmount),
      quantity: line.quantity,
      subtotal: String(line.unitPrice * line.quantity),
    })));

    const s = input.shipping;
    await tx.insert(shippings).values({
      orderId,
      recipientName: s.recipientName,
      phone: s.phone,
      address: s.address,
      addressDetail: s.addressDetail,
      latitude: s.latitude,
      longitude: s.longitude,
      courierName: s.courierName,
      courierCompany: s.courierCompany,
      courierType: s.courierType,
      price: String(s.price),
    });

    for (const line of input.lines) {
      await debitStock(tx, locationId, line, orderId);
    }

    await tx.delete(cartItems).where(eq(cartItems.userId, input.userId));
    return { orderId };
  });
}

/**
 * Void an order that never got a usable invoice. Runs in its own transaction
 * and only acts while the order is still `waiting_payment`.
 * Returns false when the order was not voided (already moved on).
 */
export async function voidLegacyOrderWithoutInvoice(args: {
  orderId: number;
  userId: number;
  reason: string;
}): Promise<boolean> {
  return db.transaction(async tx => {
    const [order] = await tx.select().from(orders)
      .where(eq(orders.id, args.orderId)).for('update').limit(1);
    if (!order || order.userId !== args.userId || order.status !== 'waiting_payment') return false;

    const [statusUpdate] = await tx.update(orders)
      .set({ status: 'cancelled', cancelledAt: new Date() })
      .where(and(eq(orders.id, order.id), eq(orders.status, 'waiting_payment')));
    if (statusUpdate.affectedRows !== 1) return false;

    await tx.insert(orderStatusLogs).values({
      orderId: order.id,
      fromStatus: 'waiting_payment',
      toStatus: 'cancelled',
      changedBy: 'system:checkout',
      note: args.reason,
    });

    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    const locationId = await loadOnlineLocationId(tx);
    for (const item of items) {
      if (!item.productId) continue;
      const [balance] = await tx.select().from(inventoryBalances)
        .where(balanceCondition(locationId, item.productId, item.variantId ?? null)).for('update').limit(1);
      if (!balance) throw new Error('Inventory balance missing while voiding order');
      await tx.update(inventoryBalances)
        .set({ quantity: sql`${inventoryBalances.quantity} + ${item.quantity}` })
        .where(eq(inventoryBalances.id, balance.id));
      if (item.variantId) {
        await tx.update(productVariants)
          .set({ stock: sql`${productVariants.stock} + ${item.quantity}` })
          .where(eq(productVariants.id, item.variantId));
      } else {
        await tx.update(products)
          .set({ stock: sql`${products.stock} + ${item.quantity}` })
          .where(eq(products.id, item.productId));
      }
      await tx.insert(inventoryMovements).values({
        locationId, productId: item.productId, variantId: item.variantId ?? null,
        quantityDelta: item.quantity, balanceAfter: balance.quantity + item.quantity,
        type: 'return', referenceType: 'order', referenceId: order.id,
      });
    }

    await tx.update(userVouchers).set({
      status: sql`CASE WHEN ${userVouchers.expiresAt} IS NOT NULL AND ${userVouchers.expiresAt} < NOW() THEN 'expired' ELSE 'available' END`,
      reservedOrderId: null,
      reservedAt: null,
    }).where(and(eq(userVouchers.reservedOrderId, order.id), eq(userVouchers.status, 'reserved')));

    await restoreCheckoutMembershipPoints(tx, {
      orderId: order.id, userId: order.userId, pointsRedeemed: order.pointsRedeemed ?? 0,
    });

    await tx.update(affiliateClicks)
      .set({ convertedOrderId: null, convertedAt: null })
      .where(eq(affiliateClicks.convertedOrderId, order.id));

    // Give the customer their cart back (skip lines they re-added meanwhile).
    const currentCart = await tx.select({ productId: cartItems.productId, variantId: cartItems.variantId })
      .from(cartItems).where(eq(cartItems.userId, args.userId)).for('update');
    const present = new Set(currentCart.map(row => cartKey(row.productId, row.variantId)));
    const restore = items.filter(item => item.productId && !present.has(cartKey(item.productId, item.variantId ?? null)));
    if (restore.length > 0) {
      await tx.insert(cartItems).values(restore.map(item => ({
        userId: args.userId, productId: item.productId!, variantId: item.variantId ?? null, quantity: item.quantity,
      })));
    }
    return true;
  });
}

export type LegacyInvoiceResult =
  | { ok: true; paymentUrl: string }
  | { ok: false; voided: boolean; code: typeof LEGACY_INVOICE_FAILED_CODE; message: string };

/**
 * Create the Xendit invoice for a freshly committed legacy order and store it.
 * On ANY failure the order is voided; the result is never a success then.
 */
export async function issueLegacyOrderInvoice(args: {
  orderId: number;
  userId: number;
  orderNumber: string;
  total: number;
  payerEmail: string;
}): Promise<LegacyInvoiceResult> {
  let reason: string;
  try {
    const invoice = await createInvoice({
      externalId: args.orderNumber,
      amount: args.total,
      payerEmail: args.payerEmail,
      description: `Pembayaran order ${args.orderNumber}`,
      orderId: args.orderId,
    });
    try {
      await db.insert(invoices).values({
        orderId: args.orderId,
        xenditId: invoice.id,
        invoiceUrl: invoice.invoiceUrl,
        amount: String(args.total),
        status: 'pending',
        expiredAt: new Date(invoice.expiryDate),
      });
      return { ok: true, paymentUrl: invoice.invoiceUrl };
    } catch (error) {
      // Without the local row the webhook cannot find this order: close the
      // provider invoice so it cannot be paid, then void the order.
      console.error('Legacy checkout: invoice row insert failed', error);
      reason = 'invoice_row_insert_failed';
      try {
        await expireInvoice(invoice.id);
      } catch (expireError) {
        console.error('Legacy checkout: expiring orphan invoice failed', expireError);
        reason = 'invoice_row_insert_failed_expire_failed';
      }
    }
  } catch (error) {
    console.error('Legacy checkout: Xendit invoice creation failed', error);
    reason = 'invoice_create_failed';
  }

  let voided = false;
  try {
    voided = await voidLegacyOrderWithoutInvoice({
      orderId: args.orderId, userId: args.userId, reason: `checkout:${reason!}`,
    });
  } catch (error) {
    // The order stays waiting_payment without an invoice; repay or the expiry
    // cron handle it. Still a failure for the customer.
    console.error('Legacy checkout: voiding order after invoice failure failed', error);
  }
  return {
    ok: false,
    voided,
    code: LEGACY_INVOICE_FAILED_CODE,
    message: voided ? LEGACY_INVOICE_FAILED_MESSAGE : LEGACY_INVOICE_FAILED_PENDING_MESSAGE,
  };
}
