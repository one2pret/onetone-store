import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import {
  affiliateClicks, invoices, memberships, memberTiers, orders, orderStatusLogs,
  pointsLedger, vouchers,
} from '@/lib/db/schema';
import { createCommissionsForOrder, rejectCommissionsForOrder } from '@/lib/affiliate/commission-lifecycle';
import { calculatePointsEarned } from '@/lib/membership-utils';
import { restoreStock } from '@/lib/stock';
import { redeemVoucherReservation, releaseVoucherReservation } from '@/lib/user-vouchers';
import { expireInvoice, getInvoice } from '@/lib/xendit';
import { isSandboxOrder } from './sandbox-legacy-guard';
import { restoreCheckoutMembershipPoints, type CheckoutTransaction } from './transactional-membership-points';

/**
 * PAY-WH-001: the only place where a non-sandbox order leaves
 * `waiting_payment`. The Xendit webhook, page sync, expiry cron, customer and
 * admin cancellation all go through here, so every path applies the same
 * effects (invoice, order, stock, voucher, points, commission, audit log) in
 * one transaction, with the order row locked first. Xendit is never called
 * inside a transaction.
 */

type Order = typeof orders.$inferSelect;
type ClosedStatus = 'expired' | 'cancelled';

export type LegacyInvoiceEvent = {
  xenditId: string;
  status: 'PAID' | 'EXPIRED';
  amount: number | null;
  paidAmount?: number | null;
  currency?: string | null;
  externalId?: string | null;
  paymentMethod?: string | null;
  paymentChannel?: string | null;
};

export type LegacySettlement = {
  /**
   * unknown: no local invoice. mismatch: amount or identity differs, nothing
   * written. conflict: money arrived for an order that can no longer be
   * fulfilled automatically; the invoice is recorded as paid for follow-up.
   */
  decision: 'paid' | 'expired' | 'duplicate' | 'conflict' | 'mismatch' | 'unknown';
  orderId?: number;
};

function matchesInvoice(event: LegacyInvoiceEvent, order: Order, invoiceAmount: number): boolean {
  if (event.externalId && event.externalId !== order.orderNumber) return false;
  if (event.currency && event.currency !== 'IDR') return false;
  if (event.amount !== invoiceAmount || Number(order.total) !== invoiceAmount) return false;
  return event.status !== 'PAID' || (event.paidAmount ?? event.amount) >= invoiceAmount;
}

/** Apply one provider-confirmed invoice status. Safe to repeat and to race. */
export async function settleLegacyInvoice(event: LegacyInvoiceEvent, source: string): Promise<LegacySettlement> {
  return db.transaction(async tx => {
    const [target] = await tx.select({ id: invoices.id, orderId: invoices.orderId }).from(invoices)
      .where(eq(invoices.xenditId, event.xenditId)).limit(1);
    if (!target) return { decision: 'unknown' };

    const [order] = await tx.select().from(orders)
      .where(eq(orders.id, target.orderId)).for('update').limit(1);
    const orderInvoices = await tx.select().from(invoices)
      .where(eq(invoices.orderId, target.orderId)).for('update');
    const invoice = orderInvoices.find(row => row.id === target.id);
    if (!order || !invoice) return { decision: 'unknown' };
    if (isSandboxOrder(order.orderNumber)) throw new Error('Sandbox order reached legacy settlement');
    const orderId = order.id;

    if (!matchesInvoice(event, order, Number(invoice.amount))) return { decision: 'mismatch', orderId };

    if (event.status === 'EXPIRED') {
      if (invoice.status === 'paid') return { decision: 'conflict', orderId };
      if (invoice.status === 'pending') {
        await tx.update(invoices).set({ status: 'expired' }).where(eq(invoices.id, invoice.id));
      }
      // A repaid order has a newer invoice: an old expiry must not close it.
      const stillPayable = orderInvoices.some(row => row.id !== invoice.id && row.status === 'pending');
      if (invoice.status !== 'pending' || order.status !== 'waiting_payment' || stillPayable) {
        return { decision: 'duplicate', orderId };
      }
      await releaseUnpaidLegacyOrder(tx, order, { toStatus: 'expired', changedBy: source });
      return { decision: 'expired', orderId };
    }

    if (invoice.status === 'paid') return { decision: 'duplicate', orderId };
    await tx.update(invoices).set({
      status: 'paid',
      paymentMethod: event.paymentMethod ?? null,
      paymentChannel: event.paymentChannel ?? null,
      paidAt: sql`NOW()`,
    }).where(eq(invoices.id, invoice.id));

    if (order.status !== 'waiting_payment') {
      // Stock, voucher and points were already released (or another invoice
      // was paid). Keep the fact that money arrived; a person decides.
      await tx.insert(orderStatusLogs).values({
        orderId, fromStatus: order.status!, toStatus: order.status!, changedBy: source,
        note: `Pembayaran diterima saat order berstatus ${order.status}. Perlu refund atau proses manual.`,
      });
      return { decision: 'conflict', orderId };
    }
    await applyPaidEffects(tx, order, { changedBy: source });
    return { decision: 'paid', orderId };
  });
}

/** waiting_payment -> packing with voucher, commission and membership effects. */
async function applyPaidEffects(tx: CheckoutTransaction, order: Order, audit: { changedBy: string; note?: string }) {
  await tx.update(orders).set({ status: 'packing', paidAt: sql`NOW()` }).where(eq(orders.id, order.id));
  await tx.insert(orderStatusLogs).values({
    orderId: order.id, fromStatus: order.status!, toStatus: 'packing', ...audit,
  });
  await redeemVoucherReservation(order.id, tx);
  await createCommissionsForOrder(order.id, tx);
  await earnMembershipRewards(tx, order);
  if (order.voucherId) {
    await tx.update(vouchers).set({ usedCount: sql`COALESCE(${vouchers.usedCount}, 0) + 1` })
      .where(eq(vouchers.id, order.voucherId));
  }
}

async function earnMembershipRewards(tx: CheckoutTransaction, order: Order) {
  if (!order.userId) return;
  const [member] = await tx.select().from(memberships)
    .where(eq(memberships.userId, order.userId)).for('update').limit(1);
  if (!member) return;
  const tiers = await tx.select().from(memberTiers).orderBy(memberTiers.sortOrder);
  const currentTier = tiers.findIndex(tier => tier.id === member.tierId);
  if (currentTier < 0) return;

  const subtotal = Number(order.subtotal);
  const delta = calculatePointsEarned(subtotal, tiers[currentTier].pointMultiplier ?? 1);
  const totalSpend = (member.totalSpend ?? 0) + subtotal;
  let tierId = member.tierId;
  for (const tier of tiers.slice(currentTier + 1)) {
    if (totalSpend < (tier.minSpend ?? 0)) break;
    tierId = tier.id;
  }
  await tx.update(memberships).set({ points: (member.points ?? 0) + delta, totalSpend, tierId })
    .where(eq(memberships.id, member.id));
  await tx.insert(pointsLedger).values({
    membershipId: member.id, orderId: order.id, delta, reason: 'order_earn',
  });
}

const POINT_HOLD_REASONS = ['order_redeem', 'order_expire_restore', 'order_cancel_restore', 'order_voucher_restore'];

/** Points debited for this order and not yet returned. */
export async function heldLegacyPoints(tx: CheckoutTransaction, orderId: number): Promise<number> {
  const entries = await tx.select({ delta: pointsLedger.delta }).from(pointsLedger)
    .where(and(eq(pointsLedger.orderId, orderId), inArray(pointsLedger.reason, POINT_HOLD_REASONS))).for('update');
  return Math.max(0, -entries.reduce((sum, entry) => sum + entry.delta, 0));
}

/**
 * Return everything an unpaid order holds. The caller must have locked `order`
 * and read it as `waiting_payment`. Lock order after the order row matches the
 * checkout commit (voucher, membership, stock) to avoid deadlocks.
 */
export async function releaseUnpaidLegacyOrder(
  tx: CheckoutTransaction,
  order: Order,
  args: { toStatus: ClosedStatus; changedBy: string; note?: string },
): Promise<void> {
  const { toStatus, changedBy, note } = args;
  if (order.status !== 'waiting_payment') throw new Error('Only an unpaid order can be released');
  await tx.update(orders).set({
    status: toStatus,
    ...(toStatus === 'expired' ? { expiredAt: sql`NOW()` } : { cancelledAt: sql`NOW()` }),
  }).where(eq(orders.id, order.id));
  await tx.insert(orderStatusLogs).values({
    orderId: order.id, fromStatus: 'waiting_payment', toStatus, changedBy, note,
  });
  await releaseVoucherReservation(order.id, tx);
  const heldPoints = await heldLegacyPoints(tx, order.id);
  if (heldPoints > 0) {
    await restoreCheckoutMembershipPoints(tx, {
      orderId: order.id, userId: order.userId, pointsRedeemed: heldPoints,
    });
  }
  await tx.update(affiliateClicks).set({ convertedOrderId: null, convertedAt: null })
    .where(eq(affiliateClicks.convertedOrderId, order.id));
  await rejectCommissionsForOrder(order.id, `order_${toStatus}`, tx);
  await restoreStock(order.id, tx);
}

/** Build an event from an authenticated Xendit lookup; null while still payable. */
export async function fetchLegacyInvoiceEvent(xenditId: string): Promise<LegacyInvoiceEvent | null> {
  const remote = await getInvoice(xenditId);
  const status = remote.status === 'SETTLED' ? 'PAID' : remote.status;
  if (status !== 'PAID' && status !== 'EXPIRED') {
    if (status === 'PENDING') return null;
    throw new Error('Unsupported Xendit invoice status');
  }
  return {
    xenditId, status, amount: remote.amount, currency: remote.currency ?? null,
    externalId: remote.externalId, paymentMethod: remote.paymentMethod ?? null,
  };
}

export async function pendingLegacyInvoices(orderId: number) {
  return db.select().from(invoices)
    .where(and(eq(invoices.orderId, orderId), eq(invoices.status, 'pending')))
    .orderBy(desc(invoices.id));
}

export type CloseUnpaidResult =
  | 'closed'
  /** Xendit says it was already paid: the payment was settled instead. */
  | 'paid'
  /** Another request finished first. */
  | 'not_waiting'
  /** Xendit could not confirm the invoice is dead; nothing was released. */
  | 'provider_unavailable';

/** Make sure no invoice of this order can still be paid. */
async function closeProviderInvoices(orderId: number, source: string): Promise<
  { result: 'dead'; invoiceIds: number[] } | { result: 'paid' | 'provider_unavailable' }
> {
  const pending = await pendingLegacyInvoices(orderId);
  try {
    for (const invoice of pending) {
      if (!invoice.xenditId) continue;
      const event = await fetchLegacyInvoiceEvent(invoice.xenditId);
      if (event?.status === 'PAID') {
        const { decision } = await settleLegacyInvoice(event, source);
        return { result: decision === 'mismatch' || decision === 'unknown' ? 'provider_unavailable' : 'paid' };
      }
      if (!event) await expireInvoice(invoice.xenditId);
    }
  } catch (error) {
    console.error('legacy_settlement', { orderId, outcome: 'provider_unavailable', error });
    return { result: 'provider_unavailable' };
  }
  return { result: 'dead', invoiceIds: pending.map(invoice => invoice.id) };
}

/** Lock a still-unpaid order whose pending invoices are all known to be dead. */
async function lockClosableOrder(tx: CheckoutTransaction, orderId: number, deadInvoiceIds: number[]) {
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update').limit(1);
  if (!order || order.status !== 'waiting_payment') return 'not_waiting' as const;
  const pending = await tx.select({ id: invoices.id }).from(invoices)
    .where(and(eq(invoices.orderId, orderId), eq(invoices.status, 'pending'))).for('update');
  // A new invoice appeared after the provider check: let the caller retry.
  if (pending.some(invoice => !deadInvoiceIds.includes(invoice.id))) return 'provider_unavailable' as const;
  return order;
}

/** Cancel or expire an unpaid order, but only once Xendit can no longer be paid. */
export async function closeUnpaidLegacyOrder(args: {
  orderId: number; toStatus: ClosedStatus; changedBy: string; note?: string;
}): Promise<CloseUnpaidResult> {
  const provider = await closeProviderInvoices(args.orderId, args.changedBy);
  if (provider.result !== 'dead') return provider.result;
  return db.transaction(async tx => {
    const order = await lockClosableOrder(tx, args.orderId, provider.invoiceIds);
    if (typeof order === 'string') return order;
    await tx.update(invoices).set({
      status: args.toStatus, ...(args.toStatus === 'cancelled' ? { cancelledAt: sql`NOW()` } : {}),
    }).where(and(eq(invoices.orderId, order.id), eq(invoices.status, 'pending')));
    await releaseUnpaidLegacyOrder(tx, order, args);
    return 'closed';
  });
}

/** Admin confirms money received outside Xendit. Same effects as a paid invoice. */
export async function confirmLegacyPaymentManually(args: {
  orderId: number; changedBy: string; note?: string;
}): Promise<CloseUnpaidResult> {
  const provider = await closeProviderInvoices(args.orderId, args.changedBy);
  if (provider.result !== 'dead') return provider.result;
  return db.transaction(async tx => {
    const order = await lockClosableOrder(tx, args.orderId, provider.invoiceIds);
    if (typeof order === 'string') return order;
    await tx.update(invoices).set({ status: 'cancelled', cancelledAt: sql`NOW()` })
      .where(and(eq(invoices.orderId, order.id), eq(invoices.status, 'pending')));
    await applyPaidEffects(tx, order, { changedBy: args.changedBy, note: args.note });
    return 'paid';
  });
}

/** Admin cancels a paid order before shipment. Refund, points and voucher stay manual. */
export async function cancelPaidLegacyOrder(orderId: number, changedBy: string): Promise<boolean> {
  return db.transaction(async tx => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update').limit(1);
    if (!order || order.status !== 'packing') return false;
    await tx.update(orders).set({ status: 'cancelled', cancelledAt: sql`NOW()` }).where(eq(orders.id, orderId));
    await tx.insert(orderStatusLogs).values({
      orderId, fromStatus: 'packing', toStatus: 'cancelled', changedBy,
    });
    await rejectCommissionsForOrder(orderId, 'order_cancelled_by_admin', tx);
    await restoreStock(orderId, tx);
    return true;
  });
}

/** Page-load fallback when a webhook was missed. */
export async function syncLegacyOrderPayment(orderId: number): Promise<LegacySettlement | null> {
  const [invoice] = await pendingLegacyInvoices(orderId);
  if (!invoice?.xenditId) return null;
  const event = await fetchLegacyInvoiceEvent(invoice.xenditId);
  return event ? settleLegacyInvoice(event, 'sync:xendit') : null;
}

