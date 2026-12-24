// app/api/orders/route.ts
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import {
  orders, orderItems, invoices, shippings, addresses,
  cartItems, products, productVariants,
} from '@/lib/db/schema';
import { eq, desc, sql } from 'drizzle-orm';
import { getApiUser } from '@/lib/api-auth';
import { generateOrderNumber } from '@/lib/utils';
import { validateStock } from '@/lib/stock';
import { resolveLegacyCheckoutShipping } from '@/lib/checkout/legacy-trusted-shipping';
import {
  commitLegacyOrderAtomically, issueLegacyOrderInvoice, LegacyCheckoutRejected,
  type LegacyCheckoutLine,
} from '@/lib/checkout/legacy-order-commit';
import { createInternalCustomerEmail } from '@/lib/registration-utils';
import { z } from 'zod';
import { resolveProductPrice } from '@/lib/product-pricing';

// GET /api/orders — user's orders with invoice & shipping info
export async function GET(request: Request) {
  const user = await getApiUser(request);
  if (!user) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const orderRows = await db.select()
      .from(orders)
      .where(eq(orders.userId, user.id))
      .orderBy(desc(orders.createdAt));

    if (orderRows.length === 0) {
      return NextResponse.json({ success: true, data: [] });
    }

    const orderIds = orderRows.map(o => o.id);

    // Fetch items, invoices, and shippings in parallel
    const [allItems, allInvoices, allShippings] = await Promise.all([
      db.select().from(orderItems).where(
        sql`${orderItems.orderId} IN (${sql.join(orderIds.map(id => sql`${id}`), sql`, `)})`
      ),
      db.select().from(invoices).where(
        sql`${invoices.orderId} IN (${sql.join(orderIds.map(id => sql`${id}`), sql`, `)})`
      ).orderBy(desc(invoices.id)),
      db.select().from(shippings).where(
        sql`${shippings.orderId} IN (${sql.join(orderIds.map(id => sql`${id}`), sql`, `)})`
      ),
    ]);

    const result = orderRows.map(order => ({
      ...order,
      items: allItems.filter(item => item.orderId === order.id),
      invoice: allInvoices.find(inv => inv.orderId === order.id && inv.status !== 'cancelled') ?? null,
      shipping: allShippings.find(s => s.orderId === order.id) ?? null,
    }));

    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: 'Gagal mengambil data pesanan' },
      { status: 500 },
    );
  }
}

const createOrderSchema = z.object({
  addressId: z.number({ required_error: 'addressId wajib diisi' }),
  // Kept for backward compatibility; the stored name comes from the server quote.
  courierName: z.string().min(1, 'courierName wajib diisi'),
  courierCompany: z.string().min(1, 'courierCompany wajib diisi'),
  courierType: z.string().min(1, 'courierType wajib diisi'),
  // Selection echo only: must equal the fresh server quote, never charged as-is.
  courierPrice: z.number().int().min(0),
  notes: z.string().optional().nullable(),
});

// POST /api/orders — create order from cart
export async function POST(request: Request) {
  const user = await getApiUser(request);
  if (!user) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const validated = createOrderSchema.safeParse(body);

    if (!validated.success) {
      return NextResponse.json(
        { success: false, error: 'Validasi gagal', errors: validated.error.flatten().fieldErrors },
        { status: 400 },
      );
    }

    const { addressId, notes } = validated.data;

    // 1. Validate address ownership
    const addressRows = await db.select().from(addresses)
      .where(eq(addresses.id, addressId))
      .limit(1);

    if (addressRows.length === 0 || addressRows[0].userId !== user.id) {
      return NextResponse.json(
        { success: false, error: 'Alamat tidak ditemukan atau bukan milik Anda' },
        { status: 400 },
      );
    }
    const address = addressRows[0];

    // 2. Get cart items
    const cart = await db.select()
      .from(cartItems)
      .leftJoin(products, eq(cartItems.productId, products.id))
      .leftJoin(productVariants, eq(cartItems.variantId, productVariants.id))
      .where(eq(cartItems.userId, user.id));

    if (cart.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Keranjang kosong' },
        { status: 400 },
      );
    }

    // 2b. Server-trusted shipping: re-quote Biteship from server-owned state.
    const trustedShipping = await resolveLegacyCheckoutShipping(user.id, addressId, {
      courierCompany: validated.data.courierCompany,
      courierType: validated.data.courierType,
      courierPrice: validated.data.courierPrice,
    });
    if (!trustedShipping.ok) {
      return NextResponse.json(
        { success: false, error: trustedShipping.error, code: trustedShipping.code },
        { status: trustedShipping.status },
      );
    }
    const { courierName, courierCompany, courierType, price: courierPrice } = trustedShipping.shipping;

    // 3. Validate stock
    const stockItems = cart.map(row => ({
      productId: row.cart_items.productId,
      variantId: row.cart_items.variantId ?? undefined,
      quantity: row.cart_items.quantity ?? 1,
      productName: row.products!.name + (row.product_variants
        ? ` (${row.product_variants.size} / ${row.product_variants.color})`
        : ''),
    }));

    const stockResult = await validateStock(stockItems);
    if (!stockResult.valid) {
      return NextResponse.json(
        { success: false, error: stockResult.errors.join(', ') },
        { status: 400 },
      );
    }

    // 4. Calculate totals
    const pricingNow = new Date();
    const subtotal = cart.reduce((sum, row) => {
      const unitPrice = resolveProductPrice({
        ...row.products!,
        priceModifier: row.product_variants?.priceModifier,
        variantSalePriceOverride: row.product_variants?.salePriceOverride,
      }, pricingNow).finalPrice;
      return sum + unitPrice * (row.cart_items.quantity ?? 1);
    }, 0);

    const total = subtotal + courierPrice;
    const orderNumber = generateOrderNumber();

    // 5. CHK-ATOM-001: order, items, shipping, stock and cart clear in ONE transaction.
    const lines: LegacyCheckoutLine[] = cart.map((row) => {
      const pricing = resolveProductPrice({
        ...row.products!,
        priceModifier: row.product_variants?.priceModifier,
        variantSalePriceOverride: row.product_variants?.salePriceOverride,
      }, pricingNow);
      return {
        productId: row.cart_items.productId,
        variantId: row.cart_items.variantId ?? null,
        quantity: row.cart_items.quantity ?? 1,
        productName: row.products!.name,
        productImage: row.products!.image,
        variantLabel: row.product_variants
          ? `${row.product_variants.size} / ${row.product_variants.color}`
          : null,
        unitPrice: pricing.finalPrice,
        regularPrice: pricing.regularPrice,
        productDiscountAmount: pricing.discountAmount,
      };
    });

    const { orderId } = await commitLegacyOrderAtomically({
      userId: user.id,
      orderNumber,
      order: {
        subtotal,
        shippingCost: courierPrice,
        total,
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
      now: pricingNow,
    });

    // 6. Xendit invoice AFTER commit. A failure voids the order and is
    // reported as an error, never as 201 Created.
    const invoiceResult = await issueLegacyOrderInvoice({
      orderId,
      userId: user.id,
      orderNumber,
      total,
      payerEmail: user.email ?? createInternalCustomerEmail(user.phone ?? String(user.id)),
    });
    if (!invoiceResult.ok) {
      return NextResponse.json(
        { success: false, error: invoiceResult.message, code: invoiceResult.code },
        { status: 502 },
      );
    }
    const paymentUrl = invoiceResult.paymentUrl;

    // Fetch created order
    const createdOrder = await db.select().from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    return NextResponse.json({
      success: true,
      data: {
        ...createdOrder[0],
        paymentUrl,
      },
    }, { status: 201 });
  } catch (error) {
    if (error instanceof LegacyCheckoutRejected) {
      return NextResponse.json(
        { success: false, error: error.message, code: error.code },
        { status: error.status },
      );
    }
    console.error('Create order error:', error);
    return NextResponse.json(
      { success: false, error: 'Gagal membuat order' },
      { status: 500 },
    );
  }
}
