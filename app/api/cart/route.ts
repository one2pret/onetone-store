// app/api/cart/route.ts
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { cartItems, products, productVariants } from '@/lib/db/schema';
import { asc, eq } from 'drizzle-orm';
import { getApiUser } from '@/lib/api-auth';
import { addCartItem, cartRejectionStatus } from '@/lib/cart-service';
import { z } from 'zod';

const addCartSchema = z.object({
  productId: z.number().int().positive(),
  variantId: z.number().int().positive().nullish(),
  quantity: z.number().int().positive().default(1),
});

// GET /api/cart
export async function GET(request: Request) {
  const user = await getApiUser(request);
  if (!user) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const rows = await db.select()
      .from(cartItems)
      .leftJoin(products, eq(cartItems.productId, products.id))
      .leftJoin(productVariants, eq(cartItems.variantId, productVariants.id))
      .where(eq(cartItems.userId, user.id))
      .orderBy(asc(cartItems.id));

    const items = rows.map(row => ({
      ...row.cart_items,
      product: row.products,
      variant: row.product_variants ?? null,
    }));

    return NextResponse.json({ success: true, data: items });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: 'Gagal mengambil data keranjang' },
      { status: 500 },
    );
  }
}

// POST /api/cart
export async function POST(request: Request) {
  const user = await getApiUser(request);
  if (!user) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const parsed = addCartSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'productId, variantId, dan quantity harus bilangan bulat positif', errors: parsed.error.flatten().fieldErrors },
        { status: 400 },
      );
    }
    const { productId, variantId, quantity } = parsed.data;
    const result = await addCartItem({ userId: user.id, productId, variantId, quantity, mode: 'increment' });
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.error, code: result.code },
        { status: cartRejectionStatus(result.code) },
      );
    }

    return NextResponse.json(
      { success: true, data: { id: result.id, quantity: result.quantity } },
      { status: result.alreadyInCart ? 200 : 201 },
    );
  } catch (error) {
    return NextResponse.json(
      { success: false, error: 'Gagal menambahkan ke keranjang' },
      { status: 500 },
    );
  }
}
