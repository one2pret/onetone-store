// lib/stock.ts — Stock restore/validate helpers
// Supports both product-level stock and variant-level stock.
// If variantId is provided, restore/validate against product_variants.stock.
// Otherwise, fallback to products.stock (produk tanpa varian).

import { db, type DbExecutor } from '@/lib/db';
import { products, productVariants, orderItems, inventoryLocations, inventoryBalances, inventoryMovements } from '@/lib/db/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';

/**
 * Kembalikan stok saat order dibatalkan. Baca variantId dari order_items.
 * Panggil di dalam transaksi yang mengubah status order, supaya stok dan
 * status berubah bersama. Pengurangan stok ada di `debitStock` (checkout).
 */
export async function restoreStock(orderId: number, executor: DbExecutor) {
  const items = await executor.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  if (items.length === 0) return;

  const [location] = await executor.select({ id: inventoryLocations.id }).from(inventoryLocations)
    .where(and(eq(inventoryLocations.isOnlineDefault, true), eq(inventoryLocations.isActive, true))).limit(1);
  if (!location) throw new Error('Gudang online default tidak ditemukan');

  const inLockOrder = [...items].sort((a, b) =>
    (a.productId ?? 0) - (b.productId ?? 0) || (a.variantId ?? 0) - (b.variantId ?? 0));
  for (const { productId, variantId, quantity } of inLockOrder) {
    if (!productId) continue;
    const [balance] = await executor.select().from(inventoryBalances).where(and(
      eq(inventoryBalances.locationId, location.id),
      eq(inventoryBalances.productId, productId),
      variantId ? eq(inventoryBalances.variantId, variantId) : isNull(inventoryBalances.variantId),
    )).for('update').limit(1);
    if (!balance) throw new Error('Saldo stok Gudang Online belum tersedia');
    await executor.update(inventoryBalances)
      .set({ quantity: sql`${inventoryBalances.quantity} + ${quantity}` })
      .where(eq(inventoryBalances.id, balance.id));
    await executor.insert(inventoryMovements).values({
      locationId: location.id, productId, variantId: variantId ?? null,
      quantityDelta: quantity, balanceAfter: balance.quantity + quantity, type: 'return',
      referenceType: 'order', referenceId: orderId,
    });
    if (variantId) {
      await executor.update(productVariants)
        .set({ stock: sql`${productVariants.stock} + ${quantity}` })
        .where(eq(productVariants.id, variantId));
    } else {
      await executor.update(products)
        .set({ stock: sql`${products.stock} + ${quantity}` })
        .where(eq(products.id, productId));
    }
  }
}

/** Validasi stok sebelum order dibuat. Cek per varian jika variantId ada. */
export async function validateStock(
  items: { productId: number; variantId?: number; quantity: number; productName: string }[],
): Promise<{ valid: boolean; errors: string[] }> {
  if (items.length === 0) return { valid: true, errors: [] };

  const errors: string[] = [];

  for (const item of items) {
    if (item.variantId) {
      // Validasi stok varian
      const rows = await db
        .select()
        .from(productVariants)
        .where(eq(productVariants.id, item.variantId))
        .limit(1);

      const variant = rows[0];

      if (!variant) {
        errors.push(`Varian ${item.productName} tidak ditemukan.`);
        continue;
      }

      if (!variant.isActive) {
        errors.push(`Varian ${item.productName} tidak aktif.`);
        continue;
      }

      const available = variant.stock ?? 0;
      if (available < item.quantity) {
        errors.push(
          `Stok ${item.productName} tidak cukup (tersedia: ${available}, diminta: ${item.quantity})`
        );
      }
    } else {
      // Validasi stok produk (tanpa varian)
      const rows = await db
        .select()
        .from(products)
        .where(eq(products.id, item.productId))
        .limit(1);

      const product = rows[0];

      if (!product) {
        errors.push(`Produk ${item.productName} tidak ditemukan.`);
        continue;
      }

      if (!product.isActive) {
        errors.push(`Produk ${item.productName} tidak aktif.`);
        continue;
      }

      const available = product.stock ?? 0;
      if (available < item.quantity) {
        errors.push(
          `Stok ${item.productName} tidak cukup (tersedia: ${available}, diminta: ${item.quantity})`
        );
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
