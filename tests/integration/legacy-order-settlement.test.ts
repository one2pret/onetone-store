// @vitest-environment node
// PAY-WH-001: payment, expiry, cancellation and repayment of a non-sandbox
// order apply every effect together, exactly once, whatever the arrival order.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/lib/db/schema';
import { repayLegacyOrder } from '@/lib/checkout/legacy-order-repay';
import {
  cancelPaidLegacyOrder, closeUnpaidLegacyOrder, confirmLegacyPaymentManually,
  settleLegacyInvoice, syncLegacyOrderPayment,
} from '@/lib/checkout/legacy-order-settlement';
import { createInvoice, expireInvoice, getInvoice } from '@/lib/xendit';
import { createDisposableDatabase, TEST_DATABASE_URL, type TestDb } from '../helpers/disposable-mysql';

let db: TestDb;
let close: (() => Promise<void>) | undefined;
vi.mock('@/lib/db', () => ({ get db() { return db; } }));
vi.mock('@/lib/xendit', () => ({ createInvoice: vi.fn(), expireInvoice: vi.fn(), getInvoice: vi.fn() }));

const TOTAL = 20000;
const WEBHOOK = 'webhook:xendit';

describe.skipIf(!TEST_DATABASE_URL)('legacy order settlement on MySQL (PAY-WH-001)', () => {
  beforeAll(async () => {
    ({ db, close } = await createDisposableDatabase('settlement'));
    await db.insert(schema.inventoryLocations).values({ id: 1, code: 'T', name: 'T', type: 'online', isOnlineDefault: true });
    await db.insert(schema.memberTiers).values([
      { id: 1, name: 'Dasar', minSpend: 0, sortOrder: 1 },
      { id: 2, name: 'Atas', minSpend: 20000, sortOrder: 2 },
    ]);
  }, 60000);
  afterAll(async () => { await close?.(); });
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  let next = 100;
  /** One order of 2 pcs: stock 5 -> 3, 10 points spent, voucher reserved. */
  async function fixture(opts: { discount?: boolean } = {}) {
    const id = next++;
    const discount = opts.discount ?? true;
    await db.insert(schema.users).values({ id, name: 'T', email: `s-${id}@example.test`, password: 'x' });
    await db.insert(schema.products).values({ id, name: `P${id}`, slug: `p-${id}`, price: '10000', stock: 3 });
    await db.insert(schema.inventoryBalances).values({ locationId: 1, productId: id, quantity: 3 });
    await db.insert(schema.memberships).values({ id, userId: id, tierId: 1, points: discount ? 40 : 50 });
    await db.insert(schema.orders).values({
      id, userId: id, orderNumber: `ORD-${id}`, status: 'waiting_payment', subtotal: '20000', total: String(TOTAL),
      pointsRedeemed: discount ? 10 : 0,
    });
    await db.insert(schema.orderItems).values({
      orderId: id, productId: id, productName: 'P', price: '10000', quantity: 2, subtotal: '20000',
    });
    if (discount) {
      await db.insert(schema.vouchers).values({ id, code: `V-${id}`, type: 'fixed', value: 1000, minSpend: 0 });
      await db.insert(schema.userVouchers).values({
        id, userId: id, voucherId: id, status: 'reserved', reservedOrderId: id, reservedAt: new Date(),
      });
      await db.update(schema.orders).set({ voucherId: id }).where(eq(schema.orders.id, id));
      await db.insert(schema.pointsLedger).values({ membershipId: id, orderId: id, delta: -10, reason: 'order_redeem' });
    }
    await addInvoice(id, `inv-${id}`);
    return id;
  }
  const addInvoice = (orderId: number, xenditId: string) => db.insert(schema.invoices).values({
    orderId, xenditId, invoiceUrl: `https://example.test/${xenditId}`, amount: String(TOTAL), status: 'pending',
  });

  async function state(id: number) {
    const [order] = await db.select().from(schema.orders).where(eq(schema.orders.id, id));
    const [product] = await db.select().from(schema.products).where(eq(schema.products.id, id));
    const [balance] = await db.select().from(schema.inventoryBalances).where(eq(schema.inventoryBalances.productId, id));
    const [member] = await db.select().from(schema.memberships).where(eq(schema.memberships.id, id));
    const [grant] = await db.select().from(schema.userVouchers).where(eq(schema.userVouchers.id, id));
    const [voucher] = await db.select().from(schema.vouchers).where(eq(schema.vouchers.id, id));
    const invoiceRows = await db.select().from(schema.invoices).where(eq(schema.invoices.orderId, id)).orderBy(schema.invoices.id);
    const logs = await db.select().from(schema.orderStatusLogs).where(eq(schema.orderStatusLogs.orderId, id));
    return {
      status: order.status, stock: [product.stock, balance.quantity], points: member.points, spend: member.totalSpend,
      tier: member.tierId, grant: grant?.status, used: voucher?.usedCount ?? 0,
      invoices: invoiceRows.map(row => row.status), logs: logs.map(log => log.toStatus),
    };
  }
  const event = (id: number, status: 'PAID' | 'EXPIRED', extra = {}) =>
    ({ xenditId: `inv-${id}`, status, amount: TOTAL, externalId: `ORD-${id}`, currency: 'IDR', ...extra });
  const remote = (id: number, status: string) => vi.mocked(getInvoice).mockResolvedValue({
    id: `inv-${id}`, status, amount: TOTAL, externalId: `ORD-${id}`,
  } as never);
  const newInvoice = (xenditId: string) => ({
    id: xenditId, invoiceUrl: `https://example.test/${xenditId}`, expiryDate: new Date(Date.now() + 3600_000).toISOString(),
  });
  const repay = (id: number, userId = id) =>
    repayLegacyOrder({ orderId: id, userId, payerEmail: 'x@example.test', note: 'test' });

  /** 20000 spent: earned points on top of what was left, promoted to tier 2. */
  const PAID = { status: 'packing', stock: [3, 3], spend: 20000, tier: 2, grant: 'redeemed', used: 1, invoices: ['paid'], logs: ['packing'] };
  const RELEASED = { stock: [5, 5], points: 50, spend: 0, tier: 1, grant: 'available', used: 0 };

  it('applies a payment once when Xendit delivers it several times at once', async () => {
    const id = await fixture();
    const results = await Promise.all([1, 2, 3, 4].map(() => settleLegacyInvoice(event(id, 'PAID'), WEBHOOK)));
    expect(results.map(result => result.decision).sort()).toEqual(['duplicate', 'duplicate', 'duplicate', 'paid']);
    const after = await state(id);
    expect(after).toMatchObject(PAID);
    const earned = await db.select().from(schema.pointsLedger).where(eq(schema.pointsLedger.orderId, id));
    expect(earned.filter(entry => entry.reason === 'order_earn')).toHaveLength(1);
    expect(after.points).toBe(40 + earned.find(entry => entry.reason === 'order_earn')!.delta);
  });

  it('returns stock, points and voucher once on repeated expiry', async () => {
    const id = await fixture();
    await Promise.all([1, 2, 3].map(() => settleLegacyInvoice(event(id, 'EXPIRED'), WEBHOOK)));
    expect(await state(id)).toEqual({ ...RELEASED, status: 'expired', invoices: ['expired'], logs: ['expired'] });
  });

  it('ends consistently when payment and expiry race', async () => {
    const id = await fixture();
    const [paid] = await Promise.all([
      settleLegacyInvoice(event(id, 'PAID'), WEBHOOK), settleLegacyInvoice(event(id, 'EXPIRED'), WEBHOOK),
    ]);
    const after = await state(id);
    // The money is recorded either way.
    expect(after.invoices).toEqual(['paid']);
    if (paid.decision === 'paid') expect(after).toMatchObject(PAID);
    else expect(after).toMatchObject({ ...RELEASED, status: 'expired', logs: ['expired', 'expired'] });
  });

  it('does not release a paid order on a late expiry', async () => {
    const id = await fixture();
    await settleLegacyInvoice(event(id, 'PAID'), WEBHOOK);
    expect((await settleLegacyInvoice(event(id, 'EXPIRED'), WEBHOOK)).decision).toBe('conflict');
    expect(await state(id)).toMatchObject(PAID);
  });

  it('records money for a cancelled order without reviving it', async () => {
    const id = await fixture();
    remote(id, 'PENDING');
    expect(await closeUnpaidLegacyOrder({ orderId: id, toStatus: 'cancelled', changedBy: 'user:1' })).toBe('closed');
    expect(expireInvoice).toHaveBeenCalledWith(`inv-${id}`);
    expect((await settleLegacyInvoice(event(id, 'PAID'), WEBHOOK)).decision).toBe('conflict');
    expect(await state(id)).toEqual({
      ...RELEASED, status: 'cancelled', invoices: ['paid'], logs: ['cancelled', 'cancelled'],
    });
  });

  it.each([
    ['amount', { amount: 1 }], ['missing amount', { amount: null }], ['paid amount', { paidAmount: 1 }],
    ['order number', { externalId: 'ORD-other' }], ['currency', { currency: 'USD' }],
  ])('writes nothing when the %s differs', async (_name, extra) => {
    const id = await fixture();
    const before = await state(id);
    expect((await settleLegacyInvoice(event(id, 'PAID', extra), WEBHOOK)).decision).toBe('mismatch');
    expect(await state(id)).toEqual(before);
  });

  it('rolls back every effect when one step fails', async () => {
    const id = await fixture();
    // Without its stock balance the release cannot complete.
    await db.delete(schema.inventoryBalances).where(eq(schema.inventoryBalances.productId, id));
    await expect(settleLegacyInvoice(event(id, 'EXPIRED'), WEBHOOK)).rejects.toThrow();
    await db.insert(schema.inventoryBalances).values({ locationId: 1, productId: id, quantity: 3 });
    expect(await state(id)).toMatchObject({
      status: 'waiting_payment', stock: [3, 3], points: 40, grant: 'reserved', invoices: ['pending'], logs: [],
    });
  });

  it('settles instead of cancelling when Xendit already has the payment', async () => {
    const id = await fixture();
    remote(id, 'SETTLED');
    expect(await closeUnpaidLegacyOrder({ orderId: id, toStatus: 'expired', changedBy: 'cron:system' })).toBe('paid');
    expect(expireInvoice).not.toHaveBeenCalled();
    expect(await state(id)).toMatchObject(PAID);
  });

  it('keeps the order when Xendit cannot be reached', async () => {
    const id = await fixture();
    vi.mocked(getInvoice).mockRejectedValue(new Error('timeout'));
    expect(await closeUnpaidLegacyOrder({ orderId: id, toStatus: 'cancelled', changedBy: 'user:1' })).toBe('provider_unavailable');
    expect(await state(id)).toMatchObject({ status: 'waiting_payment', stock: [3, 3], invoices: ['pending'] });
  });

  it('releases once when cancellation and expiry run together', async () => {
    const id = await fixture();
    remote(id, 'PENDING');
    const results = await Promise.all((['cancelled', 'expired'] as const).map(toStatus =>
      closeUnpaidLegacyOrder({ orderId: id, toStatus, changedBy: 'test' })));
    expect(results.sort()).toEqual(['closed', 'not_waiting']);
    expect(await state(id)).toMatchObject(RELEASED);
  });

  it('gives a manually confirmed payment the same effects', async () => {
    const id = await fixture();
    remote(id, 'PENDING');
    expect(await confirmLegacyPaymentManually({ orderId: id, changedBy: 'admin:1', note: 'transfer' })).toBe('paid');
    expect(await state(id)).toMatchObject({ ...PAID, invoices: ['cancelled'] });
  });

  it('cancels a paid order once and returns its stock', async () => {
    const id = await fixture();
    await settleLegacyInvoice(event(id, 'PAID'), WEBHOOK);
    const results = await Promise.all([1, 2].map(() => cancelPaidLegacyOrder(id, 'admin:1')));
    expect(results.sort()).toEqual([false, true]);
    expect(await state(id)).toMatchObject({ status: 'cancelled', stock: [5, 5] });
  });

  it('page sync settles a payment whose webhook was missed', async () => {
    const id = await fixture();
    remote(id, 'PENDING');
    expect(await syncLegacyOrderPayment(id)).toBeNull();
    remote(id, 'PAID');
    expect((await syncLegacyOrderPayment(id))?.decision).toBe('paid');
    expect(await state(id)).toMatchObject(PAID);
  });

  describe('repay', () => {
    async function expired(opts?: { discount?: boolean }) {
      const id = await fixture(opts);
      await settleLegacyInvoice(event(id, 'EXPIRED'), WEBHOOK);
      return id;
    }

    it('returns the active invoice of an unpaid order', async () => {
      const id = await fixture();
      expect(await repay(id)).toEqual({ paymentUrl: `https://example.test/inv-${id}` });
      expect(createInvoice).not.toHaveBeenCalled();
    });

    it('takes stock again, and the old expiry does not close the new invoice', async () => {
      const id = await expired({ discount: false });
      vi.mocked(createInvoice).mockResolvedValue(newInvoice(`again-${id}`) as never);
      expect(await repay(id)).toEqual({ paymentUrl: `https://example.test/again-${id}` });
      expect(await state(id)).toMatchObject({ status: 'waiting_payment', stock: [3, 3], invoices: ['expired', 'pending'] });

      await settleLegacyInvoice(event(id, 'EXPIRED'), WEBHOOK);
      expect((await state(id)).status).toBe('waiting_payment');
      await settleLegacyInvoice(event(id, 'PAID', { xenditId: `again-${id}` }), WEBHOOK);
      expect(await state(id)).toMatchObject({ status: 'packing', stock: [3, 3], invoices: ['expired', 'paid'] });
    });

    it('takes stock once when submitted twice', async () => {
      const id = await expired({ discount: false });
      let count = 0;
      vi.mocked(createInvoice).mockImplementation(async () => newInvoice(`twice-${id}-${++count}`) as never);
      const results = await Promise.allSettled([repay(id), repay(id)]);
      expect(results.some(result => result.status === 'fulfilled')).toBe(true);
      const after = await state(id);
      expect(after).toMatchObject({ status: 'waiting_payment', stock: [3, 3] });
      expect(after.invoices.filter(status => status === 'pending')).toHaveLength(1);
    });

    it.each([
      ['the voucher and points went back to the customer', true, 'DISCOUNT_RELEASED'],
      ['a payment was already received', false, 'PAYMENT_RECEIVED'],
    ])('refuses when %s', async (_name, discount, code) => {
      const id = await expired({ discount });
      if (code === 'PAYMENT_RECEIVED') await settleLegacyInvoice(event(id, 'PAID'), WEBHOOK);
      await expect(repay(id)).rejects.toMatchObject({ status: 409, code });
      expect(await state(id)).toMatchObject({ status: 'expired', stock: [5, 5] });
      expect(createInvoice).not.toHaveBeenCalled();
    });

    it('refuses without enough stock and for another customer', async () => {
      const id = await expired({ discount: false });
      await expect(repay(id, id + 5000)).rejects.toMatchObject({ status: 404 });
      await db.update(schema.products).set({ stock: 1 }).where(eq(schema.products.id, id));
      await expect(repay(id)).rejects.toMatchObject({ code: 'STOCK_INSUFFICIENT' });
      expect((await state(id)).status).toBe('expired');
    });

    it('goes back to expired and returns stock when Xendit fails', async () => {
      const id = await expired({ discount: false });
      vi.mocked(createInvoice).mockRejectedValue(new Error('xendit down'));
      await expect(repay(id)).rejects.toMatchObject({ status: 502, code: 'PAYMENT_INVOICE_FAILED' });
      expect(await state(id)).toMatchObject({ status: 'expired', stock: [5, 5], invoices: ['expired'] });
    });
  });
});
