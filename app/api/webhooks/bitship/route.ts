// app/api/webhooks/bitship/route.ts — Bitship tracking webhook
import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { shippings } from '@/lib/db/schema';
import { getTracking } from '@/lib/bitship';
import { applyConfirmedTracking } from '@/lib/shipping-tracking-update';

/**
 * This URL is public and Biteship does not sign the payload, so the body is
 * only a hint that "something changed" for a shipment we already know. The
 * status that moves orders and stock is always read back from the Biteship API.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const trackingId = body?.order_id;
  if (typeof trackingId !== 'string' || !trackingId || !body.status) {
    // Includes the empty probe sent when the webhook is registered.
    return NextResponse.json({ success: true, message: 'Ignored: missing data' });
  }

  try {
    const [shipping] = await db.select({ id: shippings.id }).from(shippings)
      .where(eq(shippings.trackingId, trackingId)).limit(1);
    if (!shipping) {
      return NextResponse.json({ success: true, message: 'Ignored: unknown tracking' });
    }

    const tracking = await getTracking(trackingId);
    if (tracking.id !== trackingId || !tracking.status) {
      throw new Error('Biteship returned an incomplete tracking response');
    }
    const result = await applyConfirmedTracking(shipping.id, {
      status: tracking.status, waybillId: tracking.waybill_id ?? null,
    });
    return NextResponse.json({ success: true, result });
  } catch (error) {
    // Non-2xx keeps the event visible as failed (and resendable) in Biteship.
    console.error('Bitship webhook error:', error);
    return NextResponse.json({ success: false, error: 'Temporary webhook failure' }, { status: 503 });
  }
}
