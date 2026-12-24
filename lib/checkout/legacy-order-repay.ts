import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import {
  affiliateClicks, invoices, orderItems, orders, orderStatusLogs, userVouchers,
} from '@/lib/db/schema';
import { validateStock } from '@/lib/stock';
import { createInvoice, expireInvoice } from '@/lib/xendit';
import {
  assertVoucherWithinLimits, debitStock, inStockLockOrder, LegacyCheckoutRejected, loadOnlineLocationId,
} from './legacy-order-commit';
import { heldLegacyPoints, releaseUnpaidLegacyOrder } from './legacy-order-settlement';
import { isSandboxOrder, SANDBOX_LEGACY_BLOCKED_MESSAGE } from './sandbox-legacy-guard';
import type { CheckoutTransaction } from './transactional-membership-points';

const INVOICE_FAILED = 'Pembayaran belum bisa dibuat. Silakan coba lagi beberapa saat lagi.';

/**
 * Return a payable invoice URL for an unpaid or expired order. An expired
 * order takes its stock again in the same transaction that reopens it, and
 * goes back to `expired` when Xendit cannot create the invoice.
 * Throws LegacyCheckoutRejected for every expected refusal.
 */
export async function repayLegacyOrder(args: {
  orderId: number; userId: number; payerEmail: string; note: string;
}): Promise<{ paymentUrl: string }> {
  const [order] = await db.select().from(orders).where(eq(orders.id, args.orderId)).limit(1);
  if (!order || order.userId !== args.userId) {
    throw new LegacyCheckoutRejected(404, 'Order tidak ditemukan', 'ORDER_NOT_FOUND');
  }
  if (order.status !== 'expired' && order.status !== 'waiting_payment') {
    throw new LegacyCheckoutRejected(400, 'Order tidak dapat dibayar', 'ORDER_NOT_PAYABLE');
  }
  if (order.status === 'waiting_payment') {
    const [active] = await db.select().from(invoices)
      .where(and(eq(invoices.orderId, order.id), eq(invoices.status, 'pending')))
      .orderBy(desc(invoices.id)).limit(1);
    if (active?.invoiceUrl) return { paymentUrl: active.invoiceUrl };
  }
  // Sandbox orders are settled against their own payment ledger.
  if (isSandboxOrder(order.orderNumber)) {
    throw new LegacyCheckoutRejected(409, SANDBOX_LEGACY_BLOCKED_MESSAGE, 'SANDBOX_ORDER');
  }

  const reopened = order.status === 'expired';
  if (reopened) await reopenExpiredOrder(args);

  let created: Awaited<ReturnType<typeof createInvoice>> | null = null;
  try {
    created = await createInvoice({
      externalId: order.orderNumber,
      amount: Number(order.total),
      payerEmail: args.payerEmail,
      description: `Pembayaran order ${order.orderNumber}`,
      orderId: order.id,
    });
    const paymentUrl = await attachInvoice(order.id, created, order.total);
    if (paymentUrl !== created.invoiceUrl) await expireInvoice(created.id);
    return { paymentUrl };
  } catch (error) {
    console.error('Repay: invoice creation failed', error);
    if (created) {
      await expireInvoice(created.id).catch(expireError =>
        console.error('Repay: expiring orphan invoice failed', expireError));
    }
    if (reopened) await returnToExpired(order.id);
    if (error instanceof LegacyCheckoutRejected) throw error;
    throw new LegacyCheckoutRejected(502, INVOICE_FAILED, 'PAYMENT_INVOICE_FAILED');
  }
}

async function reopenExpiredOrder(args: { orderId: number; userId: number; note: string }) {
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, args.orderId));
  const lines = items.map(item => {
    if (!item.productId) {
      throw new LegacyCheckoutRejected(400, `${item.productName} sudah tidak dijual`, 'PRODUCT_UNAVAILABLE');
    }
    return { productId: item.productId, variantId: item.variantId, quantity: item.quantity, productName: item.productName };
  });
  const stock = await validateStock(lines.map(line => ({ ...line, variantId: line.variantId ?? undefined })));
  if (lines.length === 0 || !stock.valid) {
    throw new LegacyCheckoutRejected(400, stock.errors.join(', ') || 'Order tidak memiliki produk', 'STOCK_INSUFFICIENT');
  }

  await db.transaction(async tx => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, args.orderId)).for('update').limit(1);
    if (!order || order.status !== 'expired') {
      throw new LegacyCheckoutRejected(409, 'Status order berubah. Muat ulang halaman.', 'ORDER_CHANGED');
    }
    if (order.voucherId) await assertVoucherWithinLimits(tx, order.voucherId, args.userId);
    const [paid] = await tx.select({ id: invoices.id }).from(invoices)
      .where(and(eq(invoices.orderId, order.id), eq(invoices.status, 'paid'))).limit(1);
    if (paid) {
      throw new LegacyCheckoutRejected(409,
        'Pembayaran untuk pesanan ini sudah kami terima. Hubungi toko untuk tindak lanjut.', 'PAYMENT_RECEIVED');
    }
    if (!await discountStillHeld(tx, order)) {
      throw new LegacyCheckoutRejected(409,
        'Voucher atau poin pesanan ini sudah dikembalikan ke akun Anda. Silakan buat pesanan baru.', 'DISCOUNT_RELEASED');
    }
    await tx.update(orders).set({
      status: 'waiting_payment', willExpiredAt: sql`NOW() + INTERVAL 24 HOUR`, expiredAt: null,
    }).where(eq(orders.id, order.id));
    await tx.insert(orderStatusLogs).values({
      orderId: order.id, fromStatus: 'expired', toStatus: 'waiting_payment',
      changedBy: `user:${args.userId}`, note: args.note,
    });
    if (order.affiliateClickId) {
      await tx.update(affiliateClicks).set({ convertedOrderId: order.id, convertedAt: sql`NOW()` })
        .where(eq(affiliateClicks.id, order.affiliateClickId));
    }
    const locationId = await loadOnlineLocationId(tx);
    for (const line of inStockLockOrder(lines)) await debitStock(tx, locationId, line, order.id);
  });
}

/** The order total keeps its discount, so the voucher and points must still be held. */
async function discountStillHeld(tx: CheckoutTransaction, order: typeof orders.$inferSelect): Promise<boolean> {
  if ((order.pointsRedeemed ?? 0) > 0 &&
      await heldLegacyPoints(tx, order.id) !== order.pointsRedeemed) return false;
  if (!order.voucherId) return true;
  // Only granted vouchers are reserved; shared codes have nothing to hold.
  const [grant] = await tx.select().from(userVouchers).where(and(
    eq(userVouchers.userId, order.userId!), eq(userVouchers.voucherId, order.voucherId),
  )).for('update').limit(1);
  return !grant || (grant.status === 'reserved' && grant.reservedOrderId === order.id);
}

/** Store the new invoice, or return the URL of the one a parallel request stored. */
async function attachInvoice(
  orderId: number,
  created: Awaited<ReturnType<typeof createInvoice>>,
  amount: string,
): Promise<string> {
  return db.transaction(async tx => {
    const [order] = await tx.select({ status: orders.status }).from(orders)
      .where(eq(orders.id, orderId)).for('update').limit(1);
    if (order?.status !== 'waiting_payment') {
      throw new LegacyCheckoutRejected(409, 'Status order berubah. Muat ulang halaman.', 'ORDER_CHANGED');
    }
    const [active] = await tx.select({ url: invoices.invoiceUrl }).from(invoices)
      .where(and(eq(invoices.orderId, orderId), eq(invoices.status, 'pending'))).for('update').limit(1);
    if (active?.url) return active.url;
    await tx.insert(invoices).values({
      orderId, xenditId: created.id, invoiceUrl: created.invoiceUrl, amount,
      status: 'pending', expiredAt: new Date(created.expiryDate),
    });
    return created.invoiceUrl;
  });
}

async function returnToExpired(orderId: number) {
  try {
    await db.transaction(async tx => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update').limit(1);
      if (order?.status !== 'waiting_payment') return;
      const [active] = await tx.select({ id: invoices.id }).from(invoices)
        .where(and(eq(invoices.orderId, orderId), eq(invoices.status, 'pending'))).for('update').limit(1);
      if (active) return;
      await releaseUnpaidLegacyOrder(tx, order, {
        toStatus: 'expired', changedBy: 'system:repay', note: 'Invoice bayar ulang gagal dibuat',
      });
    });
  } catch (error) {
    // The expiry cron releases it later; the customer already gets an error.
    console.error('Repay: returning order to expired failed', error);
  }
}
