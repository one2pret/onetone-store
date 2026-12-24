// app/actions/orders.ts
'use server';

import { db } from '@/lib/db';
import {
  orders, orderItems, cartItems, products, productVariants, users,
  orderStatusLogs, addresses, shippings, shippingHistories,
  memberships, memberTiers,
} from '@/lib/db/schema';
import { eq, desc, sql } from 'drizzle-orm';
import { isFreeShippingEligible, POINTS_REDEEM_VALUE } from '@/lib/membership-utils';
import { auth } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import { generateOrderNumber } from '@/lib/utils';
import { validateStatusTransition } from '@/lib/order-status';
import { validateStock } from '@/lib/stock';
import { resolveAffiliateAttribution } from '@/lib/affiliate/attribution';
import { holdCommissionsForOrder } from '@/lib/affiliate/commission-lifecycle';
import { resolveProductPrice } from '@/lib/product-pricing';
import { validateVoucher } from '@/app/actions/voucher';
import { canReadOrderDetail, canUseLegacyXenditOrderSync } from '@/lib/checkout/order-detail-policy';
import { isSandboxOrder, SANDBOX_LEGACY_BLOCKED_MESSAGE } from '@/lib/checkout/sandbox-legacy-guard';
import {
  cancelPaidLegacyOrder, closeUnpaidLegacyOrder, confirmLegacyPaymentManually, syncLegacyOrderPayment,
  type CloseUnpaidResult,
} from '@/lib/checkout/legacy-order-settlement';
import { repayLegacyOrder } from '@/lib/checkout/legacy-order-repay';
import { resolveLegacyCheckoutShipping } from '@/lib/checkout/legacy-trusted-shipping';
import {
  commitLegacyOrderAtomically, issueLegacyOrderInvoice, LegacyCheckoutRejected,
  type LegacyCheckoutLine,
} from '@/lib/checkout/legacy-order-commit';

/** Admin user ID from the session, or null. Every export here is a callable endpoint. */
async function currentAdminId(): Promise<string | null> {
  const session = await auth();
  return session?.user?.id && session.user.role === 'admin' ? session.user.id : null;
}

const CLOSE_REFUSED_MESSAGE: Record<CloseUnpaidResult, string> = {
  closed: 'Pesanan sudah ditutup. Muat ulang halaman.',
  paid: 'Pembayaran pesanan ini sudah diterima. Muat ulang halaman.',
  not_waiting: 'Status pesanan sudah berubah. Muat ulang halaman.',
  provider_unavailable: 'Status pembayaran belum bisa dipastikan ke Xendit. Coba lagi beberapa saat lagi.',
};

// Helper: get orders with items
async function queryOrdersWithItems(orderRows: any[]) {
  if (orderRows.length === 0) return [];
  const orderIds = orderRows.map(o => o.id);
  const allItems = await db.select().from(orderItems).where(
    sql`${orderItems.orderId} IN (${sql.join(orderIds.map(id => sql`${id}`), sql`, `)})`
  );
  return orderRows.map(order => ({
    ...order,
    items: allItems.filter(item => item.orderId === order.id),
  }));
}

// Create order from cart
export async function createOrder(prevState: any, formData: FormData) {
  const session = await auth();
  if (!session?.user?.id) {
    return { success: false, error: 'Silakan login terlebih dahulu' };
  }

  const userId = Number(session.user.id);
  const addressId = Number(formData.get('addressId'));
  // Courier fields are only a selection. The charged price comes from a
  // fresh server quote (resolveLegacyCheckoutShipping), never from the form.
  const courierSelection = {
    courierCompany: formData.get('courierCompany'),
    courierType: formData.get('courierType'),
    courierPrice: formData.get('courierPrice'),
  };
  const notes = (formData.get('notes') as string) || '';
  const voucherCode = ((formData.get('voucherCode') as string) || '').trim().toUpperCase() || null;
  const pointsToRedeem = Number(formData.get('pointsToRedeem') || 0);

  if (!Number.isSafeInteger(pointsToRedeem) || pointsToRedeem < 0) {
    return { success: false, error: 'Jumlah poin tidak valid' };
  }

  try {
    // 1. Validate address
    const addressRows = await db.select().from(addresses)
      .where(eq(addresses.id, addressId)).limit(1);
    if (addressRows.length === 0 || addressRows[0].userId !== userId) {
      return { success: false, error: 'Alamat tidak ditemukan atau bukan milik Anda' };
    }
    const address = addressRows[0];

    // 2. Get cart items with product + variant info
    const cartRows = await db.select()
      .from(cartItems)
      .leftJoin(products, eq(cartItems.productId, products.id))
      .leftJoin(productVariants, eq(cartItems.variantId, productVariants.id))
      .where(eq(cartItems.userId, userId));

    if (cartRows.length === 0) {
      return { success: false, error: 'Keranjang kosong' };
    }

    // 2b. Server-trusted shipping: re-quote Biteship from server-owned state.
    const trustedShipping = await resolveLegacyCheckoutShipping(userId, addressId, courierSelection);
    if (!trustedShipping.ok) {
      return { success: false, error: trustedShipping.error, code: trustedShipping.code };
    }
    const { courierName, courierCompany, courierType, price: courierPrice } = trustedShipping.shipping;

    // 3. Validate stock (per variant jika ada, fallback ke produk)
    const stockItems = cartRows.map(row => ({
      productId: row.cart_items.productId,
      variantId: row.cart_items.variantId ?? undefined,
      quantity: row.cart_items.quantity ?? 1,
      productName: row.products!.name +
        (row.product_variants ? ` (${row.product_variants.size} / ${row.product_variants.color})` : ''),
    }));

    const stockResult = await validateStock(stockItems);
    if (!stockResult.valid) {
      return { success: false, error: stockResult.errors.join(', ') };
    }

    // 4. Calculate subtotal — harga dasar + priceModifier varian
    const pricingNow = new Date();
    const subtotal = cartRows.reduce((sum, row) => {
      const unitPrice = resolveProductPrice({
        ...row.products!,
        priceModifier: row.product_variants?.priceModifier,
        variantSalePriceOverride: row.product_variants?.salePriceOverride,
      }, pricingNow).finalPrice;
      return sum + unitPrice * (row.cart_items.quantity ?? 1);
    }, 0);

    // 4b. Validate voucher (if provided)
    let voucherId: number | null = null;
    let userVoucherId: number | null = null;
    let discountAmount = 0;
    let voucherFreeShipping = false;
    let voucherAllowsPoints = true;

    if (voucherCode) {
      const voucherResult = await validateVoucher(voucherCode, subtotal);
      if (!voucherResult.valid) return { success: false, error: voucherResult.error };
      voucherId = voucherResult.voucherId;
      userVoucherId = voucherResult.userVoucherId;
      discountAmount = voucherResult.discountAmount;
      voucherFreeShipping = voucherResult.freeShipping;
      voucherAllowsPoints = voucherResult.allowPoints;
    }

    // 4c. Check free shipping from membership tier
    const membership = await db
      .select()
      .from(memberships)
      .innerJoin(memberTiers, eq(memberships.tierId, memberTiers.id))
      .where(eq(memberships.userId, userId))
      .limit(1)
      .then((r) => r[0] ?? null);

    const tierFreeShipping = isFreeShippingEligible(
      subtotal,
      membership?.member_tiers?.freeShippingThreshold ?? null,
      null
    );

    const freeShipping = voucherFreeShipping || tierFreeShipping;
    const actualShippingCost = freeShipping ? 0 : courierPrice;

    // 4d. Points redemption — validate dan hitung
    let redeemAmount = 0;
    if (pointsToRedeem > 0) {
      if (!voucherAllowsPoints) {
        return { success: false, error: 'Voucher ini tidak dapat digabung dengan penggunaan poin' };
      }
      const memberPoints = membership?.memberships.points ?? 0;
      if (pointsToRedeem > memberPoints) {
        return { success: false, error: 'Poin tidak cukup' };
      }
      const afterVoucher = subtotal - discountAmount + actualShippingCost;
      redeemAmount = pointsToRedeem * POINTS_REDEEM_VALUE;
      if (redeemAmount > afterVoucher) {
        return { success: false, error: 'Poin yang dipakai melebihi total belanja' };
      }
    }

    const total = subtotal - discountAmount - redeemAmount + actualShippingCost;
    // Xendit cannot collect Rp0, so such an order could never be completed.
    if (total <= 0) {
      return { success: false, error: 'Total pembayaran harus lebih dari Rp0. Kurangi poin yang dipakai.' };
    }
    const orderNumber = generateOrderNumber();

    // 4e. Attribution affiliate — dibaca dari cookie _otref, sebelum order dibuat.
    // Komisi BELUM dibuat di sini (order masih waiting_payment, bisa expired) —
    // lihat lib/order-status.ts untuk lifecycle komisi setelah order paid/delivered.
    const attribution = await resolveAffiliateAttribution(userId);

    // 5. CHK-ATOM-001: order, voucher reservation, points debit, affiliate
    // click, items, shipping, stock and cart clear in ONE transaction.
    const lines: LegacyCheckoutLine[] = cartRows.map((row) => {
      const pricing = resolveProductPrice({
        ...row.products!,
        priceModifier: row.product_variants?.priceModifier,
        variantSalePriceOverride: row.product_variants?.salePriceOverride,
      }, pricingNow);
      const variant = row.product_variants;
      return {
        productId: row.cart_items.productId,
        variantId: row.cart_items.variantId ?? null,
        quantity: row.cart_items.quantity ?? 1,
        productName: row.products!.name,
        productImage: row.products!.image,
        variantLabel: variant ? `${variant.size} / ${variant.color}` : null,
        unitPrice: pricing.finalPrice,
        regularPrice: pricing.regularPrice,
        productDiscountAmount: pricing.discountAmount,
      };
    });

    const { orderId } = await commitLegacyOrderAtomically({
      userId,
      orderNumber,
      order: {
        storeId: 1,
        voucherId,
        subtotal,
        discountAmount,
        pointsRedeemed: pointsToRedeem,
        shippingCost: actualShippingCost,
        total,
        affiliateId: attribution?.affiliateId ?? null,
        affiliateCode: attribution?.affiliateCode ?? null,
        affiliateLinkId: attribution?.affiliateLinkId ?? null,
        affiliateClickId: attribution?.affiliateClickId ?? null,
        shippingName: address.recipientName,
        shippingPhone: address.phone,
        shippingAddress: address.address,
        notes: notes || null,
      },
      lines,
      shipping: {
        recipientName: address.recipientName,
        phone: address.phone,
        address: address.address,
        addressDetail: address.detail,
        latitude: address.latitude,
        longitude: address.longitude,
        courierName,
        courierCompany,
        courierType,
        price: courierPrice,
      },
      userVoucherId,
      pointsDebit: pointsToRedeem > 0 && membership
        ? { membershipId: membership.memberships.id, points: pointsToRedeem }
        : null,
      now: pricingNow,
    });

    // 6. Xendit invoice AFTER commit. A failure voids the order and is
    // reported as a failure, never as a successful checkout.
    const userRows = await db.select().from(users)
      .where(eq(users.id, userId)).limit(1);
    const invoiceResult = await issueLegacyOrderInvoice({
      orderId,
      userId,
      orderNumber,
      total,
      payerEmail: userRows[0]?.email || '',
    });

    revalidatePath('/orders');
    revalidatePath('/cart');

    if (!invoiceResult.ok) {
      return { success: false, error: invoiceResult.message, code: invoiceResult.code };
    }

    return { success: true, orderId, paymentUrl: invoiceResult.paymentUrl };
  } catch (error) {
    if (error instanceof LegacyCheckoutRejected) {
      return { success: false, error: error.message, code: error.code };
    }
    console.error('Create order error:', error);
    return { success: false, error: 'Gagal membuat order' };
  }
}

// Cancel order by customer
export async function cancelOrderByCustomer(orderId: number) {
  const session = await auth();
  if (!session?.user?.id) {
    return { success: false, error: 'Silakan login terlebih dahulu' };
  }

  const userId = Number(session.user.id);

  try {
    const orderRows = await db.select().from(orders)
      .where(eq(orders.id, orderId)).limit(1);

    if (orderRows.length === 0 || orderRows[0].userId !== userId) {
      return { success: false, error: 'Order tidak ditemukan' };
    }

    const order = orderRows[0];
    if (isSandboxOrder(order.orderNumber)) {
      return { success: false, error: SANDBOX_LEGACY_BLOCKED_MESSAGE };
    }

    if (order.status !== 'waiting_payment') {
      return { success: false, error: 'Hanya order berstatus waiting_payment yang dapat dibatalkan' };
    }

    const result = await closeUnpaidLegacyOrder({ orderId, toStatus: 'cancelled', changedBy: `user:${userId}` });
    revalidatePath('/orders');
    revalidatePath('/dashboard/orders');
    if (result !== 'closed') return { success: false, error: CLOSE_REFUSED_MESSAGE[result] };
    return { success: true };
  } catch (error) {
    console.error('Cancel order error:', error);
    return { success: false, error: 'Gagal membatalkan order' };
  }
}

// Repay expired order
export async function repayOrder(orderId: number): Promise<{
  success: boolean;
  error?: string;
  paymentUrl?: string;
}> {
  const session = await auth();
  if (!session?.user?.id) {
    return { success: false, error: 'Silakan login terlebih dahulu' };
  }

  const userId = Number(session.user.id);

  try {
    const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
    const { paymentUrl } = await repayLegacyOrder({
      orderId, userId, payerEmail: user?.email || '', note: 'Pembayaran ulang',
    });
    revalidatePath('/orders');
    return { success: true, paymentUrl };
  } catch (error) {
    if (error instanceof LegacyCheckoutRejected) return { success: false, error: error.message };
    console.error('Repay order error:', error);
    return { success: false, error: 'Gagal membuat pembayaran ulang' };
  }
}

// Cancel order by admin
export async function cancelOrderByAdmin(orderId: number) {
  const session = await auth();
  if (!session?.user?.id || (session.user as any).role !== 'admin') {
    return { success: false, error: 'Hanya admin yang dapat membatalkan order' };
  }

  const adminId = session.user.id;

  try {
    const orderRows = await db.select().from(orders)
      .where(eq(orders.id, orderId)).limit(1);

    if (orderRows.length === 0) {
      return { success: false, error: 'Order tidak ditemukan' };
    }

    const order = orderRows[0];
    if (isSandboxOrder(order.orderNumber)) {
      return { success: false, error: SANDBOX_LEGACY_BLOCKED_MESSAGE };
    }
    const allowedStatuses = ['waiting_payment', 'packing'];

    if (!allowedStatuses.includes(order.status!)) {
      return { success: false, error: `Order berstatus "${order.status}" tidak dapat dibatalkan oleh admin` };
    }

    if (order.status === 'waiting_payment') {
      const result = await closeUnpaidLegacyOrder({ orderId, toStatus: 'cancelled', changedBy: `admin:${adminId}` });
      if (result !== 'closed') return { success: false, error: CLOSE_REFUSED_MESSAGE[result] };
    } else if (!await cancelPaidLegacyOrder(orderId, `admin:${adminId}`)) {
      return { success: false, error: CLOSE_REFUSED_MESSAGE.not_waiting };
    }

    revalidatePath('/orders');
    revalidatePath('/dashboard/orders');
    return { success: true };
  } catch (error) {
    console.error('Admin cancel order error:', error);
    return { success: false, error: 'Gagal membatalkan order' };
  }
}

// Get order tracking info
export async function getOrderTracking(orderId: number): Promise<{
  success: boolean;
  error?: string;
  data?: { shipping: any | null; histories: any[] };
}> {
  const session = await auth();
  if (!session?.user?.id) {
    return { success: false, error: 'Silakan login terlebih dahulu' };
  }

  const userId = Number(session.user.id);
  const isAdmin = (session.user as any).role === 'admin';

  try {
    const orderRows = await db.select().from(orders)
      .where(eq(orders.id, orderId)).limit(1);

    if (orderRows.length === 0) {
      return { success: false, error: 'Order tidak ditemukan' };
    }

    const order = orderRows[0];
    if (!isAdmin && order.userId !== userId) {
      return { success: false, error: 'Order tidak ditemukan' };
    }

    const shippingRows = await db.select().from(shippings)
      .where(eq(shippings.orderId, orderId)).limit(1);

    if (shippingRows.length === 0) {
      return { success: true, data: { shipping: null, histories: [] } };
    }

    const shipping = shippingRows[0];
    const histories = await db.select().from(shippingHistories)
      .where(eq(shippingHistories.shippingId, shipping.id))
      .orderBy(desc(shippingHistories.updatedAt));

    return { success: true, data: { shipping, histories } };
  } catch (error) {
    console.error('Get order tracking error:', error);
    return { success: false, error: 'Gagal mengambil data tracking' };
  }
}

// Get user's orders
export async function getUserOrders() {
  const session = await auth();
  if (!session?.user?.id) return [];
  const userId = Number(session.user.id);
  const orderRows = await db.select().from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.createdAt));
  return queryOrdersWithItems(orderRows);
}

// Get single order
// Fallback sync: query Xendit invoice status directly, update DB if paid/expired.
// Digunakan bila webhook belum masuk (mis. reverse-proxy issue, token mismatch, network delay).
const SYNC_THROTTLE_MS = 30_000;
const _syncCache = new Map<number, number>();

export async function syncOrderPayment(orderId: number): Promise<{ synced: boolean; status?: string }> {
  try {
    const session = await auth();
    if (!session?.user?.id) return { synced: false };
    const requesterId = Number(session.user.id);
    const requesterRole = (session.user as { role?: string }).role;
    const lastSync = _syncCache.get(orderId) ?? 0;
    if (Date.now() - lastSync < SYNC_THROTTLE_MS) {
      return { synced: false };
    }
    _syncCache.set(orderId, Date.now());

    const orderRows = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (orderRows.length === 0) return { synced: false };
    const order = orderRows[0];
    if (!canReadOrderDetail({ requesterId, requesterRole, orderUserId: order.userId })) {
      return { synced: false };
    }
    // A sandbox order MUST be reconciled exclusively through the authenticated,
    // transactional Xendit SBX webhook. The old page-load sync can restore
    // stock non-atomically and is not safe for sandbox order state.
    if (!canUseLegacyXenditOrderSync(order.orderNumber)) {
      return { synced: false, status: order.status ?? undefined };
    }
    if (order.status !== 'waiting_payment') return { synced: false, status: order.status ?? undefined };

    const settlement = await syncLegacyOrderPayment(orderId);
    if (settlement?.decision === 'paid') return { synced: true, status: 'packing' };
    if (settlement?.decision === 'expired') return { synced: true, status: 'expired' };
    if (settlement?.decision === 'mismatch') {
      console.error('legacy_settlement', { orderId, outcome: 'mismatch', source: 'sync' });
    }
    return { synced: false, status: order.status ?? undefined };
  } catch (err) {
    console.error('syncOrderPayment error:', err);
    return { synced: false };
  }
}

export async function getOrder(id: number) {
  const session = await auth();
  if (!session?.user?.id) return null;

  const rows = await db.select()
    .from(orders)
    .leftJoin(users, eq(orders.userId, users.id))
    .where(eq(orders.id, id))
    .limit(1);

  if (rows.length === 0) return null;

  // Customer order pages display recipient phone/address and invoice info.
  // A logged-in user must never be able to read another user's order by ID.
  if (!canReadOrderDetail({
    requesterId: Number(session.user.id),
    requesterRole: (session.user as { role?: string }).role,
    orderUserId: rows[0].orders.userId,
  })) {
    return null;
  }

  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, id));

  return {
    ...rows[0].orders,
    items,
    user: rows[0].users,
  };
}

// Get all orders (admin)
export async function getAllOrders() {
  if (!(await currentAdminId())) return [];

  const rows = await db.select()
    .from(orders)
    .leftJoin(users, eq(orders.userId, users.id))
    .orderBy(desc(orders.createdAt));

  const orderIds = rows.map(r => r.orders.id);
  let allItems: any[] = [];
  if (orderIds.length > 0) {
    allItems = await db.select().from(orderItems).where(
      sql`${orderItems.orderId} IN (${sql.join(orderIds.map(id => sql`${id}`), sql`, `)})`
    );
  }

  return rows.map(row => ({
    ...row.orders,
    items: allItems.filter(item => item.orderId === row.orders.id),
    user: row.users,
  }));
}

// Change order status with validation and audit log
export async function changeOrderStatus(
  orderId: number,
  newStatus: string,
  note?: string,
) {
  // Exposed to the browser as a server action: the admin layout does not
  // protect it, so the role and the audit actor come from the session.
  const adminId = await currentAdminId();
  if (!adminId) return { success: false, error: 'Unauthorized' };

  try {
    const orderRows = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (orderRows.length === 0) {
      return { success: false, error: 'Order tidak ditemukan' };
    }

    const order = orderRows[0];
    if (isSandboxOrder(order.orderNumber)) {
      return { success: false, error: SANDBOX_LEGACY_BLOCKED_MESSAGE };
    }
    const currentStatus = order.status!;

    if (!validateStatusTransition(currentStatus, newStatus)) {
      return {
        success: false,
        error: `Transisi status dari "${currentStatus}" ke "${newStatus}" tidak valid`,
      };
    }

    const changedBy = `admin:${adminId}`;
    const auditNote = note || undefined;
    if (newStatus === 'cancelled') return cancelOrderByAdmin(orderId);
    if (newStatus === 'waiting_payment') {
      // Reopening takes stock and needs a new invoice.
      return { success: false, error: 'Pelanggan perlu memakai tombol Bayar Ulang untuk membuka pesanan ini' };
    }
    if (newStatus === 'expired') {
      const result = await closeUnpaidLegacyOrder({ orderId, toStatus: 'expired', changedBy, note: auditNote });
      if (result !== 'closed') return { success: false, error: CLOSE_REFUSED_MESSAGE[result] };
    } else if (newStatus === 'packing') {
      const result = await confirmLegacyPaymentManually({ orderId, changedBy, note: auditNote });
      if (result !== 'paid') return { success: false, error: CLOSE_REFUSED_MESSAGE[result] };
    } else {
      const moved = await db.transaction(async tx => {
        const [locked] = await tx.select({ status: orders.status }).from(orders)
          .where(eq(orders.id, orderId)).for('update').limit(1);
        if (locked?.status !== currentStatus) return false;
        await tx.update(orders).set(newStatus === 'delivered'
          ? { status: 'delivered', deliveredAt: sql`NOW()` }
          : { status: 'shipping', shippingAt: sql`NOW()` }).where(eq(orders.id, orderId));
        if (newStatus === 'delivered') await holdCommissionsForOrder(orderId, tx);
        await tx.insert(orderStatusLogs).values({
          orderId, fromStatus: currentStatus, toStatus: newStatus, changedBy, note: note || null,
        });
        return true;
      });
      if (!moved) return { success: false, error: CLOSE_REFUSED_MESSAGE.not_waiting };
    }

    revalidatePath('/dashboard/orders');
    revalidatePath('/orders');
    return { success: true };
  } catch (error) {
    return { success: false, error: 'Gagal mengubah status order' };
  }
}

export async function rollbackOrderStatus(
  orderId: number,
  targetStatus: string,
  note: string,
) {
  try {
    const adminId = await currentAdminId();
    if (!adminId) return { success: false, error: 'Unauthorized' };
    if (!note.trim()) {
      return { success: false, error: 'Alasan rollback wajib diisi' };
    }

    const orderRows = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (orderRows.length === 0) return { success: false, error: 'Order tidak ditemukan' };

    const order = orderRows[0];
    if (isSandboxOrder(order.orderNumber)) {
      return { success: false, error: SANDBOX_LEGACY_BLOCKED_MESSAGE };
    }
    const currentStatus = order.status!;

    const { ROLLBACK_TRANSITIONS } = await import('@/lib/order-status');
    if (ROLLBACK_TRANSITIONS[currentStatus as keyof typeof ROLLBACK_TRANSITIONS] !== targetStatus) {
      return { success: false, error: 'Rollback tidak diizinkan untuk status ini' };
    }

    const updateData: Record<string, any> = { status: targetStatus as any };
    if (targetStatus === 'packing') updateData.shippingAt = null;
    if (targetStatus === 'shipping') updateData.deliveredAt = null;

    await db.update(orders).set(updateData).where(eq(orders.id, orderId));

    await db.insert(orderStatusLogs).values({
      orderId,
      fromStatus: currentStatus,
      toStatus: targetStatus,
      changedBy: `admin:${adminId}`,
      note: `[ROLLBACK] ${note}`,
    });

    revalidatePath('/dashboard/orders');
    revalidatePath('/orders');
    return { success: true };
  } catch {
    return { success: false, error: 'Gagal rollback status' };
  }
}

// Get dashboard stats (admin)
export async function getDashboardStats() {
  if (!(await currentAdminId())) throw new Error('Unauthorized');

  const allOrders = await db.select().from(orders);

  const now = new Date();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const weekStart = new Date(now);
  weekStart.setDate(weekStart.getDate() - weekStart.getDay());
  weekStart.setHours(0, 0, 0, 0);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  const todayOrders = allOrders.filter(o => o.createdAt && new Date(o.createdAt) >= todayStart);
  const paidOrders = allOrders.filter(o => o.paidAt !== null);
  const totalRevenue = paidOrders.reduce((sum, o) => sum + Number(o.total), 0);
  const todayRevenue = paidOrders
    .filter(o => o.paidAt && new Date(o.paidAt) >= todayStart)
    .reduce((sum, o) => sum + Number(o.total), 0);
  const weekRevenue = paidOrders
    .filter(o => o.paidAt && new Date(o.paidAt) >= weekStart)
    .reduce((sum, o) => sum + Number(o.total), 0);
  const monthRevenue = paidOrders
    .filter(o => o.paidAt && new Date(o.paidAt) >= monthStart)
    .reduce((sum, o) => sum + Number(o.total), 0);

  const ordersByStatus: Record<string, number> = {};
  for (const order of allOrders) {
    const status = order.status || 'waiting_payment';
    ordersByStatus[status] = (ordersByStatus[status] || 0) + 1;
  }

  const allProducts = await db.select().from(products);

  return {
    totalOrders: allOrders.length,
    todayOrders: todayOrders.length,
    totalRevenue,
    todayRevenue,
    weekRevenue,
    monthRevenue,
    waitingPaymentOrders: ordersByStatus['waiting_payment'] || 0,
    packingOrders: ordersByStatus['packing'] || 0,
    shippingOrders: ordersByStatus['shipping'] || 0,
    ordersByStatus,
    totalProducts: allProducts.length,
    activeProducts: allProducts.filter(p => p.isActive).length,
  };
}
