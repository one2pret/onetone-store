// app/(shop)/orders/[id]/page.tsx
import { auth } from '@/lib/auth';
import { getOrder, syncOrderPayment } from '@/app/actions/orders';
import { formatRupiah, formatDate, formatShortDate, getStatusColor, getStatusLabel } from '@/lib/utils';
import { redirect, notFound } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { ArrowLeft, Package, MapPin, Clock, Truck, ShoppingBag } from 'lucide-react';
import { db } from '@/lib/db';
import { invoices, shippings, shippingHistories, sandboxBookings } from '@/lib/db/schema';
import { canViewSandboxBooking, sandboxBookingSummary } from '@/lib/checkout/sandbox-booking-summary';
import { eq, desc } from 'drizzle-orm';
import { PaymentCountdown } from '@/components/shop/PaymentCountdown';
import { TrackingTimeline } from '@/components/shop/TrackingTimeline';
import { OrderStepper } from '@/components/shop/OrderStepper';
import { OrderActions } from './OrderActions';

interface Props {
  params: Promise<{ id: string }>;
}

function ProductThumb({ src, alt }: { src?: string | null; alt: string }) {
  if (src) {
    return (
      <div className="w-14 h-14 rounded-md overflow-hidden shrink-0 border border-border bg-muted">
        <Image
          src={src}
          alt={alt}
          width={56}
          height={56}
          loading="lazy"
          className="w-full h-full object-cover"
        />
      </div>
    );
  }
  return (
    <div className="w-14 h-14 rounded-md shrink-0 bg-muted flex items-center justify-center">
      <ShoppingBag className="w-6 h-6 text-muted-foreground" />
    </div>
  );
}

export default async function OrderDetailPage({ params }: Props) {
  const session = await auth();
  if (!session) {
    redirect('/login?redirect=/orders');
  }

  const { id } = await params;
  let order = await getOrder(Number(id));

  if (!order) {
    notFound();
  }

  // Fallback: bila webhook Xendit belum masuk, sinkron langsung ke Xendit
  if (order.status === 'waiting_payment') {
    const sync = await syncOrderPayment(order.id);
    if (sync.synced) {
      order = await getOrder(order.id);
      if (!order) notFound();
    }
  }

  // Get invoice info
  const invoiceRows = await db.select().from(invoices)
    .where(eq(invoices.orderId, order.id))
    .orderBy(desc(invoices.id))
    .limit(1);
  const invoice = invoiceRows[0] ?? null;

  // Get shipping + tracking
  const shippingRows = await db.select().from(shippings)
    .where(eq(shippings.orderId, order.id))
    .limit(1);
  const shipping = shippingRows[0] ?? null;

  let trackingHistories: any[] = [];
  if (shipping) {
    trackingHistories = await db.select().from(shippingHistories)
      .where(eq(shippingHistories.shippingId, shipping.id))
      .orderBy(desc(shippingHistories.updatedAt));
  }

  // getOrder() already enforced customer ownership before any booking lookup.
  // This summary is intentionally independent of the booking POST gate.
  const sandboxBooking = canViewSandboxBooking(order.orderNumber)
    ? sandboxBookingSummary((await db.select({
        mode: sandboxBookings.mode,
        status: sandboxBookings.status,
        waybillId: sandboxBookings.waybillId,
      }).from(sandboxBookings).where(eq(sandboxBookings.orderId, order.id)).limit(1))[0])
    : null;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <Link
        href="/orders"
        className="flex items-center gap-2 text-muted-foreground hover:text-foreground mb-6 transition"
      >
        <ArrowLeft className="w-4 h-4" />
        Kembali ke Pesanan
      </Link>

      {/* Header */}
      <div className="bg-card rounded-xl border border-border p-6 mb-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-sm text-muted-foreground">No. Pesanan</p>
            <p className="text-base sm:text-xl font-mono font-bold text-foreground break-all">{order.orderNumber}</p>
            <p className="text-sm text-muted-foreground mt-1 flex items-center gap-1">
              <Clock className="w-4 h-4" />
              {order.createdAt && formatDate(order.createdAt)}
            </p>
          </div>
          <div className="text-right">
            <span className={`inline-flex px-3 py-1 text-sm font-medium rounded-full ${getStatusColor(order.status || 'waiting_payment')}`}>
              {getStatusLabel(order.status || 'waiting_payment')}
            </span>
            {order.status === 'waiting_payment' && order.willExpiredAt && (
              <div className="mt-2">
                <PaymentCountdown expiresAt={order.willExpiredAt} />
              </div>
            )}
          </div>
        </div>

        {/* Order Progress Stepper */}
        <div className="mt-6 pt-6 border-t border-border">
          <OrderStepper
            status={order.status || 'waiting_payment'}
            timestamps={{
              createdAt: formatShortDate(order.createdAt),
              paidAt: formatShortDate(order.paidAt),
              shippedAt: formatShortDate(order.shippingAt),
              deliveredAt: formatShortDate(order.deliveredAt),
            }}
          />
        </div>

        {/* Action Buttons */}
        <OrderActions
          orderId={order.id}
          status={order.status || 'waiting_payment'}
          invoiceUrl={invoice?.invoiceUrl || null}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Order Items */}
        <div className="lg:col-span-2">
          <div className="bg-card rounded-xl border border-border p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4 flex items-center gap-2">
              <Package className="w-5 h-5" />
              Item Pesanan ({order.items.length} produk)
            </h2>
            <div className="divide-y divide-slate-100">
              {order.items.map((item) => (
                <div key={item.id} className="py-4 flex items-center gap-4">
                  <ProductThumb src={(item as any).productImage} alt={item.productName} />
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-foreground truncate">{item.productName}</p>
                    {(item as any).variantLabel && (
                      <p className="text-xs text-muted-foreground mt-0.5">{(item as any).variantLabel}</p>
                    )}
                    <p className="text-sm text-muted-foreground mt-0.5">
                      {formatRupiah(item.price)} × {item.quantity}
                    </p>
                  </div>
                  <p className="font-semibold text-foreground shrink-0">
                    {formatRupiah(item.subtotal)}
                  </p>
                </div>
              ))}
            </div>

            <div className="border-t border-border pt-4 mt-4 space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Subtotal</span>
                <span>{formatRupiah(order.subtotal)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Ongkos Kirim</span>
                <span>{formatRupiah(order.shippingCost || '0')}</span>
              </div>
              <div className="flex justify-between font-semibold text-lg pt-2 border-t border-border">
                <span>Total Pembayaran</span>
                <span className="text-primary">{formatRupiah(order.total)}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Shipping Info */}
          <div className="bg-card rounded-xl border border-border p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4 flex items-center gap-2">
              <MapPin className="w-5 h-5" />
              Pengiriman
            </h2>
            <div className="space-y-2 text-sm">
              <p className="font-medium text-foreground">{order.shippingName}</p>
              <p className="text-muted-foreground">{order.shippingPhone}</p>
              <p className="text-muted-foreground">{order.shippingAddress}</p>
              {shipping && (
                <div className="mt-3 pt-3 border-t border-border">
                  <p className="text-xs text-muted-foreground">Kurir</p>
                  <p className="font-medium text-foreground">{shipping.courierName}</p>
                  {shipping.trackingId && (
                    <p className="text-xs text-muted-foreground mt-1">
                      Tracking: {shipping.waybillId || shipping.trackingId}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Stored Biteship booking is a TEST reservation, never proof of delivery. */}
          {sandboxBooking && (
            <div className="bg-card rounded-xl border border-border p-6" data-testid="sandbox-booking-summary">
              <h2 className="text-lg font-semibold text-foreground mb-2 flex items-center gap-2">
                <Truck className="w-5 h-5" />
                Pengiriman Biteship — TESTING
              </h2>
              <p className="text-sm text-muted-foreground">
                Simulasi pengiriman, bukan resi aktif atau bukti paket sudah dijemput.
                Status pesanan tetap mengikuti proses OneTone.
              </p>
              <p className="mt-3 text-sm font-medium text-foreground">
                {sandboxBooking.status === 'booked' ? 'Booking TEST berhasil dicatat.' :
                  sandboxBooking.status === 'needs_reconciliation' ? 'Booking TEST belum dapat dikonfirmasi; hubungi admin.' :
                  'Booking TEST ditolak; hubungi admin.'}
              </p>
              {sandboxBooking.status === 'booked' && sandboxBooking.waybillId && (
                <p className="mt-2 text-sm text-muted-foreground break-all">
                  Waybill simulasi: <span className="font-mono">{sandboxBooking.waybillId}</span>
                </p>
              )}
            </div>
          )}

          {/* Tracking */}
          {(order.status === 'shipping' || order.status === 'delivered') && (
            <div className="bg-card rounded-xl border border-border p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4 flex items-center gap-2">
                <Truck className="w-5 h-5" />
                Lacak Pengiriman
              </h2>
              <TrackingTimeline
                histories={trackingHistories}
                currentStatus={shipping?.status || ''}
              />
            </div>
          )}

          {/* Notes */}
          {order.notes && (
            <div className="bg-card rounded-xl border border-border p-6">
              <h2 className="text-lg font-semibold text-foreground mb-2">Catatan</h2>
              <p className="text-sm text-muted-foreground">{order.notes}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
