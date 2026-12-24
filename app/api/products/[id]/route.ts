// app/api/products/[id]/route.ts
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { products, categories, productVariants } from '@/lib/db/schema';
import { and, asc, eq, ne } from 'drizzle-orm';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    const rows = await db.select()
      .from(products)
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .where(and(
        eq(products.id, Number(id) || 0),
        eq(products.isActive, true),
        ne(products.channel, 'store_only'),
      ))
      .limit(1);

    if (rows.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Produk tidak ditemukan' },
        { status: 404 }
      );
    }

    const variants = await db.select().from(productVariants)
      .where(and(eq(productVariants.productId, rows[0].products.id), eq(productVariants.isActive, true)))
      .orderBy(asc(productVariants.id));

    return NextResponse.json({
      success: true,
      data: {
        ...rows[0].products,
        category: rows[0].categories,
        variants,
      },
    });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: 'Gagal mengambil data produk' },
      { status: 500 }
    );
  }
}
