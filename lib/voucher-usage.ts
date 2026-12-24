// lib/voucher-usage.ts — Quota and per-customer limits of a voucher.
import { and, eq, notInArray, sql } from 'drizzle-orm';
import type { DbExecutor } from '@/lib/db';
import { orders, type vouchers } from '@/lib/db/schema';

type VoucherLimits = Pick<typeof vouchers.$inferSelect, 'id' | 'quota' | 'usedCount' | 'audience' | 'maxUsesPerUser'>;

/**
 * Why this voucher cannot be used on one more order, or null.
 *
 * `usedCount` rises when an order is paid, so unpaid orders are counted here
 * to stop a quota from being promised twice. To make the answer binding, lock
 * the voucher row and call this before any non-locking read of the transaction.
 */
export async function voucherLimitError(
  executor: DbExecutor,
  voucher: VoucherLimits,
  userId: number | null,
): Promise<string | null> {
  if (voucher.quota !== null) {
    const [unpaid] = await executor.select({ count: sql<number>`COUNT(*)` }).from(orders)
      .where(and(eq(orders.voucherId, voucher.id), eq(orders.status, 'waiting_payment')));
    if ((voucher.usedCount ?? 0) + Number(unpaid.count) >= voucher.quota) {
      return 'Kuota voucher sudah habis';
    }
  }
  // A new_user voucher is a personal grant with its own single-use status.
  if (userId !== null && voucher.audience !== 'new_user') {
    const [used] = await executor.select({ count: sql<number>`COUNT(*)` }).from(orders)
      .where(and(
        eq(orders.voucherId, voucher.id), eq(orders.userId, userId),
        notInArray(orders.status, ['expired', 'cancelled']),
      ));
    if (Number(used.count) >= voucher.maxUsesPerUser) {
      return 'Batas pemakaian voucher ini untuk akun Anda sudah tercapai';
    }
  }
  return null;
}
