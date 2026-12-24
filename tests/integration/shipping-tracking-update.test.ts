// @vitest-environment node
// SEC-WH-002: courier updates move order, stock and commission together, once.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as schema from '@/lib/db/schema';
import { applyConfirmedTracking } from '@/lib/shipping-tracking-update';
import { createDisposableDatabase, TEST_DATABASE_URL, type TestDb } from '../helpers/disposable-mysql';

let db: TestDb;
let close: (() => Promise<void>) | undefined;
vi.mock('@/lib/db', () => ({ get db() { return db; } }));

describe.skipIf(!TEST_DATABASE_URL)('confirmed Biteship tracking on MySQL', () => {
  beforeAll(async () => {
    ({ db, close } = await createDisposableDatabase('tracking'));
    await db.insert(schema.inventoryLocations).values({ id: 1, code: 'T', name: 'T', type: 'online', isOnlineDefault: true });
    await db.insert(schema.users).values({ id: 1, name: 'Aff', email: 'aff@example.test', password: 'x' });
    await db.insert(schema.affiliates).values({ id: 1, userId: 1, code: 'AFF', status: 'active' });
  }, 60000);
  afterAll(async () => { await close?.(); });

  let id = 100;
  async function fixture(orderStatus: 'packing' | 'shipping' | 'delivered' | 'cancelled' = 'shipping') {
    id += 1;
    await db.insert(schema.products).values({ id, name: `P${id}`, slug: `p-${id}`, price: '10000', stock: 3 });
    await db.insert(schema.inventoryBalances).values({ locationId: 1, productId: id, quantity: 3 });
    await db.insert(schema.orders).values({ id, orderNumber: `ORD-${id}`, status: orderStatus, subtotal: '20000', total: '20000' });
    await db.insert(schema.orderItems).values({ orderId: id, productId: id, productName: 'P', price: '10000', quantity: 2, subtotal: '20000' });
    await db.insert(schema.shippings).values({ id, orderId: id, recipientName: 'T', phone: '0', address: 'T', trackingId: `TRK${id}`, status: 'confirmed' });
    await db.insert(schema.affiliateCommissions).values({ affiliateId: 1, orderId: id, baseAmount: '20000', ratePercent: '5', amount: '1000', status: 'pending' });
    return id;
  }
  async function state(orderId: number) {
    const one = async <T>(rows: Promise<T[]>) => (await rows)[0];
    return {
      order: await one(db.select().from(schema.orders).where(eq(schema.orders.id, orderId))),
      stock: (await one(db.select().from(schema.products).where(eq(schema.products.id, orderId)))).stock,
      balance: (await one(db.select().from(schema.inventoryBalances).where(eq(schema.inventoryBalances.productId, orderId)))).quantity,
      commission: (await one(db.select().from(schema.affiliateCommissions).where(eq(schema.affiliateCommissions.orderId, orderId)))).status,
      shipping: await one(db.select().from(schema.shippings).where(eq(schema.shippings.id, orderId))),
      histories: await db.select().from(schema.shippingHistories).where(eq(schema.shippingHistories.shippingId, orderId)),
      logs: await db.select().from(schema.orderStatusLogs).where(eq(schema.orderStatusLogs.orderId, orderId)),
    };
  }

  it('delivers once and starts the commission hold', async () => {
    const order = await fixture();
    expect(await applyConfirmedTracking(order, { status: 'delivered', waybillId: 'WB' })).toBe('delivered');
    expect(await applyConfirmedTracking(order, { status: 'delivered', waybillId: 'WB' })).toBe('duplicate');
    const s = await state(order);
    expect(s.order.status).toBe('delivered');
    expect(s.shipping.waybillId).toBe('WB');
    expect(s.commission).toBe('holding');
    expect(s.histories).toHaveLength(1);
    expect(s.logs).toHaveLength(1);
  });

  it('restores stock exactly once for concurrent cancellations', async () => {
    const order = await fixture();
    const results = await Promise.all(Array.from({ length: 5 }, () =>
      applyConfirmedTracking(order, { status: 'cancelled', waybillId: null })));
    expect(results.filter(r => r === 'cancelled')).toHaveLength(1);
    const s = await state(order);
    expect([s.stock, s.balance]).toEqual([5, 5]);
    expect(s.commission).toBe('rejected');
    expect(s.logs).toHaveLength(1);
  });

  it.each(['delivered', 'cancelled'] as const)('never reopens or restocks a %s order', async status => {
    const order = await fixture(status);
    expect(await applyConfirmedTracking(order, { status: 'returned', waybillId: null })).toBe('recorded');
    const s = await state(order);
    expect(s.order.status).toBe(status);
    expect([s.stock, s.balance]).toEqual([3, 3]);
    expect(s.logs).toHaveLength(0);
  });

  it('records progress without moving the order', async () => {
    const order = await fixture();
    expect(await applyConfirmedTracking(order, { status: 'picked', waybillId: null })).toBe('recorded');
    const s = await state(order);
    expect([s.order.status, s.shipping.status, s.stock]).toEqual(['shipping', 'picked', 3]);
  });

  it('rolls everything back when stock cannot be restored', async () => {
    const order = await fixture();
    await db.delete(schema.inventoryBalances).where(eq(schema.inventoryBalances.productId, order));
    await expect(applyConfirmedTracking(order, { status: 'cancelled', waybillId: null })).rejects.toThrow();
    const [row] = await db.select().from(schema.orders).where(eq(schema.orders.id, order));
    const [shipping] = await db.select().from(schema.shippings).where(eq(schema.shippings.id, order));
    expect([row.status, shipping.status]).toEqual(['shipping', 'confirmed']);
  });
});
