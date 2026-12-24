import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { orders, orderStatusLogs, shippingHistories, shippings } from '@/lib/db/schema';
import { holdCommissionsForOrder, rejectCommissionsForOrder } from '@/lib/affiliate/commission-lifecycle';
import { restoreStock } from '@/lib/stock';

const CANCELLED_STATUSES = ['cancelled', 'returned', 'rejected'];
/** Only a paid order that is still in fulfilment may be moved by the courier. */
const IN_FULFILMENT = ['packing', 'shipping'];

export type ConfirmedTracking = { status: string; waybillId: string | null };
export type TrackingUpdateResult = 'unknown' | 'duplicate' | 'recorded' | 'delivered' | 'cancelled';

/**
 * Apply a courier status that was read from the Biteship API (never from a raw
 * webhook body). Shipping row, history, order status, stock, commission and
 * audit log change in one transaction with the order row locked, so repeated
 * or concurrent callbacks cannot restore stock twice.
 */
export async function applyConfirmedTracking(
  shippingId: number,
  tracking: ConfirmedTracking,
): Promise<TrackingUpdateResult> {
  return db.transaction(async tx => {
    const [target] = await tx.select({ orderId: shippings.orderId }).from(shippings)
      .where(eq(shippings.id, shippingId)).limit(1);
    if (!target) return 'unknown';
    const [order] = await tx.select().from(orders)
      .where(eq(orders.id, target.orderId)).for('update').limit(1);
    const [shipping] = await tx.select().from(shippings)
      .where(eq(shippings.id, shippingId)).for('update').limit(1);
    if (!order || !shipping) return 'unknown';

    const { status, waybillId } = tracking;
    const inFulfilment = IN_FULFILMENT.includes(order.status ?? '');
    const delivers = status === 'delivered' && inFulfilment;
    const cancels = CANCELLED_STATUSES.includes(status) && inFulfilment;
    const newWaybill = waybillId && waybillId !== shipping.waybillId ? waybillId : null;
    if (shipping.status === status && !newWaybill && !delivers && !cancels) return 'duplicate';

    await tx.update(shippings)
      .set({ status, ...(newWaybill ? { waybillId: newWaybill } : {}) })
      .where(eq(shippings.id, shipping.id));
    await tx.insert(shippingHistories).values({
      shippingId: shipping.id,
      status,
      note: waybillId ? `Waybill: ${waybillId}` : null,
    });

    if (delivers) {
      await tx.update(orders).set({ status: 'delivered', deliveredAt: new Date() }).where(eq(orders.id, order.id));
      // Affiliate: commission pending -> holding, mulai hitung mundur hold period
      await holdCommissionsForOrder(order.id, tx);
    } else if (cancels) {
      await tx.update(orders).set({ status: 'cancelled', cancelledAt: new Date() }).where(eq(orders.id, order.id));
      await restoreStock(order.id, tx);
      await rejectCommissionsForOrder(order.id, 'order_cancelled_shipping', tx);
    } else {
      return 'recorded';
    }

    const toStatus = delivers ? 'delivered' : 'cancelled';
    await tx.insert(orderStatusLogs).values({
      orderId: order.id, fromStatus: order.status!, toStatus, changedBy: 'webhook:bitship',
    });
    return toStatus;
  });
}
