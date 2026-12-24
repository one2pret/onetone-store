// app/api/orders/[id]/repay/route.ts
import { NextResponse } from 'next/server';
import { getApiUser } from '@/lib/api-auth';
import { LegacyCheckoutRejected } from '@/lib/checkout/legacy-order-commit';
import { repayLegacyOrder } from '@/lib/checkout/legacy-order-repay';
import { createInternalCustomerEmail } from '@/lib/registration-utils';

// POST /api/orders/[id]/repay — repay expired order or retry failed payment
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
    const { paymentUrl } = await repayLegacyOrder({
      orderId: Number(id),
      userId: user.id,
      payerEmail: user.email ?? createInternalCustomerEmail(user.phone ?? String(user.id)),
      note: 'Pembayaran ulang via API',
    });
    return NextResponse.json({ success: true, data: { paymentUrl } });
  } catch (error) {
    if (error instanceof LegacyCheckoutRejected) {
      return NextResponse.json(
        { success: false, error: error.message, code: error.code },
        { status: error.status },
      );
    }
    console.error('Repay order error:', error);
    return NextResponse.json(
      { success: false, error: 'Gagal membuat pembayaran ulang' },
      { status: 500 },
    );
  }
}
