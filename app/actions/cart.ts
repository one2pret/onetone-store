// app/actions/cart.ts
'use server';

import { db } from '@/lib/db';
import { cartItems, products, productVariants } from '@/lib/db/schema';
import { eq, and } from 'drizzle-orm';
import { auth } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import { calculateCartSubtotal } from '@/lib/cart-pricing';
import { addCartItem, setCartItemQuantity } from '@/lib/cart-service';

type CartWriteMode = 'increment' | 'ensure';

// Get user's cart — includes variant join
export async function getCart() {
  const session = await auth();
  if (!session?.user?.id) return [];

  const userId = Number(session.user.id);

  const rows = await db
    .select()
    .from(cartItems)
    .leftJoin(products, eq(cartItems.productId, products.id))
    .leftJoin(productVariants, eq(cartItems.variantId, productVariants.id))
    .where(eq(cartItems.userId, userId));

  return rows.map((row) => ({
    ...row.cart_items,
    product: row.products!,
    variant: row.product_variants ?? null,
  }));
}

// Get cart count
export async function getCartCount() {
  const cart = await getCart();
  return cart.reduce((sum, item) => sum + (item.quantity || 0), 0);
}

// Get cart total (respects priceModifier)
export async function getCartTotal() {
  const cart = await getCart();
  return calculateCartSubtotal(cart);
}

async function writeCartItem(
  productId: number,
  quantity: number,
  variantId: number | undefined,
  mode: CartWriteMode,
) {
  const session = await auth();
  if (!session?.user?.id) {
    return { success: false, error: 'Silakan login terlebih dahulu' };
  }

  try {
    const result = await addCartItem({
      userId: Number(session.user.id), productId, quantity, variantId, mode,
    });
    if (!result.ok) return { success: false, error: result.error };

    revalidatePath('/cart');
    revalidatePath('/checkout');
    return { success: true, quantity: result.quantity, alreadyInCart: result.alreadyInCart };
  } catch (error) {
    console.error('Add to cart error:', error);
    return { success: false, error: 'Gagal menambahkan ke keranjang' };
  }
}

// Add to cart intentionally increments an existing product+variant quantity.
export async function addToCart(productId: number, quantity = 1, variantId?: number) {
  return writeCartItem(productId, quantity, variantId, 'increment');
}

// Buy-now behavior is idempotent: insert when absent, keep quantity when present.
export async function ensureCartItem(productId: number, quantity = 1, variantId?: number) {
  return writeCartItem(productId, quantity, variantId, 'ensure');
}

// Update cart item quantity
export async function updateCartItem(cartItemId: number, quantity: number) {
  const session = await auth();
  if (!session?.user?.id) return { success: false, error: 'Unauthorized' };

  try {
    const result = await setCartItemQuantity({ userId: Number(session.user.id), cartItemId, quantity });
    if (!result.ok) return { success: false, error: result.error };
    revalidatePath('/cart');
    revalidatePath('/checkout');
    return { success: true };
  } catch {
    return { success: false, error: 'Gagal update keranjang' };
  }
}

// Remove item from cart
export async function removeFromCart(cartItemId: number) {
  const session = await auth();
  if (!session?.user?.id) return { success: false, error: 'Unauthorized' };

  if (!Number.isInteger(cartItemId) || cartItemId <= 0) {
    return { success: false, error: 'Data keranjang tidak valid' };
  }

  const userId = Number(session.user.id);

  try {
    const ownedRows = await db.select({ id: cartItems.id }).from(cartItems)
      .where(and(eq(cartItems.id, cartItemId), eq(cartItems.userId, userId)))
      .limit(1);
    if (ownedRows.length === 0) {
      return { success: false, error: 'Item keranjang tidak ditemukan' };
    }

    await db.delete(cartItems).where(
      and(eq(cartItems.id, cartItemId), eq(cartItems.userId, userId)),
    );
    revalidatePath('/cart');
    revalidatePath('/checkout');
    return { success: true };
  } catch {
    return { success: false, error: 'Gagal hapus dari keranjang' };
  }
}

// Clear cart
export async function clearCart() {
  const session = await auth();
  if (!session?.user?.id) return { success: false, error: 'Unauthorized' };

  const userId = Number(session.user.id);
  try {
    await db.delete(cartItems).where(eq(cartItems.userId, userId));
    revalidatePath('/cart');
    return { success: true };
  } catch {
    return { success: false, error: 'Gagal mengosongkan keranjang' };
  }
}
