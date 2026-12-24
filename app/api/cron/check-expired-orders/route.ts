// app/api/cron/check-expired-orders/route.ts — Safety net for missed Xendit webhooks
import { NextResponse } from 'next/server';
import { and, eq, notLike, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { orders } from '@/lib/db/schema';
import { closeUnpaidLegacyOrder } from '@/lib/checkout/legacy-order-settlement';
import { isSandboxOrder } from '@/lib/checkout/sandbox-legacy-guard';
import { isAuthorizedCronRequest } from '@/lib/cron-auth';

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const overdue = await db.select({ id: orders.id, orderNumber: orders.orderNumber }).from(orders)
      .where(and(
        eq(orders.status, 'waiting_payment'),
        // Sandbox orders are settled only by their own transactional webhook.
        notLike(orders.orderNumber, 'SBX-%'),
        sql`${orders.willExpiredAt} < NOW()`,
      ));

    // `paid` counts payments whose webhook was missed; `failed` is retried on
    // the next run because the order is left untouched.
    const counts = { expired: 0, paid: 0, failed: 0 };
    for (const order of overdue) {
      if (isSandboxOrder(order.orderNumber)) continue;
      try {
        const result = await closeUnpaidLegacyOrder({
          orderId: order.id, toStatus: 'expired', changedBy: 'cron:system',
        });
        if (result === 'closed') counts.expired++;
        else if (result === 'paid') counts.paid++;
        else if (result === 'provider_unavailable') counts.failed++;
      } catch (error) {
        console.error('Cron expired orders: order failed', { orderId: order.id, error });
        counts.failed++;
      }
    }
    return NextResponse.json({ success: true, ...counts });
  } catch (error) {
    console.error('Cron expired orders error:', error);
    return NextResponse.json({ success: false, error: 'Internal error' }, { status: 500 });
  }
}
