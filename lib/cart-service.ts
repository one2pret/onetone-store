// lib/cart-service.ts — Cart write rules shared by the web actions and the mobile API.
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@/lib/db';
import { cartItems, products, productVariants } from '@/lib/db/schema';

export type CartRejectionCode =
  | 'invalid_quantity'
  | 'product_unavailable'
  | 'variant_required'
  | 'variant_unavailable'
  | 'insufficient_stock'
  | 'item_not_found';

type CartRejection = { ok: false; code: CartRejectionCode; error: string };
const reject = (code: CartRejectionCode, error: string): CartRejection => ({ ok: false, code, error });

const activeVariantOf = (productId: number) =>
  and(eq(productVariants.productId, productId), eq(productVariants.isActive, true));

/**
 * Put a product, or one of its variants, in the cart. `increment` adds to the
 * quantity already there; `ensure` (buy now) leaves an existing item alone.
 */
export async function addCartItem(args: {
  userId: number;
  productId: number;
  variantId?: number | null;
  quantity: number;
  mode: 'increment' | 'ensure';
}): Promise<CartRejection | { ok: true; id: number; quantity: number; alreadyInCart: boolean }> {
  const { userId, productId, quantity, mode } = args;
  const variantId = args.variantId ?? null;
  if (!Number.isInteger(quantity) || quantity <= 0) {
    return reject('invalid_quantity', 'Jumlah produk tidak valid');
  }

  const [product] = await db.select().from(products).where(eq(products.id, productId)).limit(1);
  if (!product?.isActive) {
    return reject('product_unavailable', 'Produk tidak ditemukan atau tidak aktif');
  }

  let stock = product.stock;
  if (variantId !== null) {
    const [variant] = await db.select().from(productVariants).where(eq(productVariants.id, variantId)).limit(1);
    if (!variant) return reject('variant_unavailable', 'Varian tidak ditemukan');
    if (variant.productId !== productId) {
      return reject('variant_unavailable', 'Varian tidak sesuai dengan produk');
    }
    if (!variant.isActive) {
      return reject('variant_unavailable', 'Varian ini tidak aktif dan tidak dapat ditambahkan ke keranjang');
    }
    stock = variant.stock;
  } else {
    const [variant] = await db.select({ id: productVariants.id }).from(productVariants)
      .where(activeVariantOf(productId)).limit(1);
    if (variant) return reject('variant_required', 'Pilih varian produk terlebih dahulu');
  }

  const [existing] = await db.select().from(cartItems).where(and(
    eq(cartItems.userId, userId),
    eq(cartItems.productId, productId),
    variantId === null ? isNull(cartItems.variantId) : eq(cartItems.variantId, variantId),
  )).limit(1);

  const total = (mode === 'increment' ? existing?.quantity ?? 0 : 0) + quantity;
  if (stock !== null && stock < total) {
    return reject('insufficient_stock', `Stok tidak mencukupi (tersisa ${stock})`);
  }

  if (!existing) {
    const [result] = await db.insert(cartItems).values({ userId, productId, variantId, quantity });
    return { ok: true, id: Number(result.insertId), quantity, alreadyInCart: false };
  }
  if (mode === 'ensure') {
    return { ok: true, id: existing.id, quantity: existing.quantity ?? 1, alreadyInCart: true };
  }
  await db.update(cartItems).set({ quantity: total })
    .where(and(eq(cartItems.id, existing.id), eq(cartItems.userId, userId)));
  return { ok: true, id: existing.id, quantity: total, alreadyInCart: true };
}

/** Set the quantity of an owned cart item; zero or less removes it. */
export async function setCartItemQuantity(args: {
  userId: number; cartItemId: number; quantity: number;
}): Promise<CartRejection | { ok: true; removed: boolean }> {
  const { userId, cartItemId, quantity } = args;
  if (!Number.isInteger(quantity)) return reject('invalid_quantity', 'Data keranjang tidak valid');

  const owned = and(eq(cartItems.id, cartItemId), eq(cartItems.userId, userId));
  const [row] = Number.isInteger(cartItemId) && cartItemId > 0
    ? await db.select().from(cartItems)
      .leftJoin(products, eq(cartItems.productId, products.id))
      .leftJoin(productVariants, eq(cartItems.variantId, productVariants.id))
      .where(owned).limit(1)
    : [];
  if (!row) return reject('item_not_found', 'Item keranjang tidak ditemukan');

  if (quantity <= 0) {
    await db.delete(cartItems).where(owned);
    return { ok: true, removed: true };
  }
  const variant = row.product_variants;
  if (!row.products?.isActive || (variant && !variant.isActive)) {
    return reject(variant ? 'variant_unavailable' : 'product_unavailable', 'Produk atau varian tidak aktif');
  }
  const stock = variant ? variant.stock : row.products.stock ?? 0;
  if (quantity > stock) return reject('insufficient_stock', `Stok tersisa ${stock}`);
  await db.update(cartItems).set({ quantity }).where(owned);
  return { ok: true, removed: false };
}

/** HTTP status for the mobile API. */
export function cartRejectionStatus(code: CartRejectionCode): number {
  return code === 'product_unavailable' || code === 'item_not_found' ? 404 : 400;
}
