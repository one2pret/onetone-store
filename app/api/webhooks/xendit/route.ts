// app/api/webhooks/xendit/route.ts — Xendit payment webhook
import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { invoices, orders } from '@/lib/db/schema';
import { sandboxOrderEnabled } from '@/lib/checkout/sandbox-order-policy';
import { isSandboxOrder } from '@/lib/checkout/sandbox-legacy-guard';
import { settleLegacyInvoice } from '@/lib/checkout/legacy-order-settlement';
import {
  isSandboxInvoiceCallback,
  validCallbackToken,
} from '@/lib/checkout/sandbox-xendit-webhook';
import { handleSandboxInvoiceCallback } from '@/lib/checkout/handle-sandbox-invoice-callback';

const callbackSchema = z.object({
  id: z.string().min(1),
  external_id: z.string().nullish(),
  status: z.enum(['PAID', 'SETTLED', 'EXPIRED']),
  amount: z.number().nullish(),
  paid_amount: z.number().nullish(),
  currency: z.string().nullish(),
  payment_method: z.string().max(100).nullish(),
  payment_channel: z.string().max(100).nullish(),
});

function dispatchValidatedSandboxCallback(body: unknown) {
  // Do not let SBX invoices fall through to legacy settlement.
  // A temporary failure prompts Xendit to retry when staging is re-enabled.
  if (!sandboxOrderEnabled(
    process.env.CHECKOUT_SANDBOX_ORDER_ENABLED,
    process.env.XENDIT_SECRET_KEY,
  )) {
    console.error('Sandbox Xendit callback received while sandbox checkout disabled');
    return NextResponse.json({
      success: false, error: 'Sandbox callback temporarily unavailable',
    }, { status: 503 });
  }
  return handleSandboxInvoiceCallback(body);
}

const retryLater = () => NextResponse.json(
  { success: false, error: 'Temporary webhook failure' }, { status: 503 });

export async function POST(request: Request) {
  if (!validCallbackToken(request.headers.get('x-callback-token'), process.env.XENDIT_WEBHOOK_TOKEN)) {
    return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
  }

  const body: unknown = await request.json().catch(() => null);
  // Xendit Test Mode has one Invoice callback URL. Dispatch sandbox invoices
  // before any legacy lookup so callbacks arriving before the local invoice
  // row is saved return 503 (retry) instead of being lost as 200.
  // This is only a routing hint; the sandbox processor validates the stored
  // Xendit ID, order number and amount under database locks.
  if (isSandboxInvoiceCallback(body)) return dispatchValidatedSandboxCallback(body);

  const parsed = callbackSchema.safeParse(body);
  if (!parsed.success) {
    const status = (body as { status?: unknown } | null)?.status;
    if (callbackSchema.shape.status.safeParse(status).success) {
      console.error('legacy_settlement', { providerStatus: status, outcome: 'invalid_payload' });
      return NextResponse.json({ success: false, error: 'Payload tidak valid' }, { status: 400 });
    }
    return NextResponse.json({ success: true, message: 'Ignored: unsupported callback' });
  }
  const callback = parsed.data;

  try {
    // Defense in depth: a callback with a missing/mismatched external_id
    // must still never route a known SBX invoice through legacy settlement.
    const [known] = await db.select({ orderNumber: orders.orderNumber }).from(invoices)
      .innerJoin(orders, eq(invoices.orderId, orders.id))
      .where(eq(invoices.xenditId, callback.id)).limit(1);
    if (known && isSandboxOrder(known.orderNumber)) return dispatchValidatedSandboxCallback(body);
    if (!known) return await unknownInvoice(callback.external_id);

    const { decision, orderId } = await settleLegacyInvoice({
      xenditId: callback.id,
      status: callback.status === 'EXPIRED' ? 'EXPIRED' : 'PAID',
      amount: callback.amount ?? null,
      paidAmount: callback.paid_amount,
      currency: callback.currency,
      externalId: callback.external_id,
      paymentMethod: callback.payment_method,
      paymentChannel: callback.payment_channel,
    }, 'webhook:xendit');

    const outcome = { orderId, providerStatus: callback.status, outcome: decision };
    if (decision === 'mismatch') {
      console.error('legacy_settlement', outcome);
      return NextResponse.json(
        { success: false, error: 'Identitas atau nominal invoice tidak cocok' }, { status: 409 });
    }
    if (decision === 'conflict') {
      // Acknowledged: a retry cannot fix it. The order log keeps the evidence.
      console.error('legacy_settlement', outcome);
      return NextResponse.json({ success: true, code: 'manual_reconciliation_required' });
    }
    console.info('legacy_settlement', outcome);
    return NextResponse.json({ success: true, result: decision });
  } catch (error) {
    // Everything rolled back: a non-2xx answer makes Xendit deliver it again.
    console.error('legacy_settlement', { providerStatus: callback.status, outcome: 'retry', error });
    return retryLater();
  }
}

/** An invoice of one of our orders that we never stored must stay visible as failed. */
async function unknownInvoice(externalId: string | null | undefined) {
  const [order] = externalId
    ? await db.select({ id: orders.id }).from(orders).where(eq(orders.orderNumber, externalId)).limit(1)
    : [];
  if (!order) return NextResponse.json({ success: true, message: 'Ignored: unknown invoice' });
  console.error('legacy_settlement', { orderId: order.id, outcome: 'invoice_not_recorded' });
  return retryLater();
}
