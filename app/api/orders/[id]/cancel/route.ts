// app/api/orders/[id]/cancel/route.ts
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { orders } from '@/lib/db/schema';
import { eq } from 'drizzle-orm';
import { getApiUser } from '@/lib/api-auth';
import { closeUnpaidLegacyOrder } from '@/lib/checkout/legacy-order-settlement';
import { confirmSandboxVoucherCancellation } from '@/lib/checkout/confirm-sandbox-voucher-cancellation';
import { SandboxWebhookRejected } from '@/lib/checkout/process-sandbox-webhook';
import { isSandboxOrder, SANDBOX_LEGACY_BLOCKED_MESSAGE } from '@/lib/checkout/sandbox-legacy-guard';

// POST /api/orders/[id]/cancel — cancel order by customer
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getApiUser(request);
  if (!user) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { id } = await params;
    const orderId = Number(id);

    // Get order
    const orderRows = await db.select().from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (orderRows.length === 0 || orderRows[0].userId !== user.id) {
      return NextResponse.json({ success: false, error: 'Order tidak ditemukan' }, { status: 404 });
    }

    const order = orderRows[0];

    if (order.voucherId != null && isSandboxOrder(order.orderNumber)) {
      try {
        const result = await confirmSandboxVoucherCancellation(order.id, user.id);
        console.info('sandbox_cancellation', { orderId: order.id, outcome: result.decision });
        if (result.decision === 'conflict') {
          return NextResponse.json({ success: false, code: 'manual_reconciliation_required' }, { status: 409 });
        }
        return NextResponse.json({ success: true, result: result.decision });
      } catch (error) {
        const status = error instanceof SandboxWebhookRejected ? error.status : 503;
        console.error('sandbox_cancellation', { orderId: order.id, outcome: 'rejected', httpStatus: status });
        return NextResponse.json({
          success: false, error: error instanceof SandboxWebhookRejected ? error.message : 'Pembatalan perlu rekonsiliasi',
        }, { status });
      }
    }

    if (order.status !== 'waiting_payment') {
      return NextResponse.json(
        { success: false, error: 'Hanya order berstatus menunggu pembayaran yang dapat dibatalkan' },
        { status: 400 },
      );
    }

    if (isSandboxOrder(order.orderNumber)) {
      return NextResponse.json(
        { success: false, error: SANDBOX_LEGACY_BLOCKED_MESSAGE, code: 'manual_reconciliation_required' },
        { status: 409 },
      );
    }

    const result = await closeUnpaidLegacyOrder({ orderId, toStatus: 'cancelled', changedBy: `user:${user.id}` });
    if (result === 'provider_unavailable') {
      return NextResponse.json(
        { success: false, error: 'Status pembayaran belum bisa dipastikan. Coba lagi.', code: 'PAYMENT_PROVIDER_UNAVAILABLE' },
        { status: 503 },
      );
    }
    if (result !== 'closed') {
      return NextResponse.json(
        { success: false, error: 'Status pesanan sudah berubah', code: result === 'paid' ? 'ORDER_PAID' : 'ORDER_CHANGED' },
        { status: 409 },
      );
    }

    return NextResponse.json({ success: true });
  } catch {
    console.error('order_cancellation', { outcome: 'retry' });
    return NextResponse.json(
      { success: false, error: 'Gagal membatalkan order' },
      { status: 500 },
    );
  }
}
