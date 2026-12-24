// @vitest-environment node
// CHK-ATOM-001: legacy checkout (web server action + POST /api/orders) must
// commit all order writes in one transaction and must never report success
// when the Xendit invoice cannot be created.
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import mysql, { type Connection, type Pool } from 'mysql2/promise';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as schema from '@/lib/db/schema';

import { POST as apiCreateOrder } from '@/app/api/orders/route';
import { createOrder } from '@/app/actions/orders';
import { getApiUser } from '@/lib/api-auth';
import { auth } from '@/lib/auth';
import { createInvoice, expireInvoice } from '@/lib/xendit';
import { resolveLegacyCheckoutShipping } from '@/lib/checkout/legacy-trusted-shipping';
import { resolveAffiliateAttribution } from '@/lib/affiliate/attribution';

vi.mock('@/lib/api-auth', () => ({ getApiUser: vi.fn() }));
vi.mock('@/lib/auth', () => ({ auth: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/xendit', () => ({ createInvoice: vi.fn(), expireInvoice: vi.fn(), getInvoice: vi.fn() }));
vi.mock('@/lib/checkout/legacy-trusted-shipping', () => ({ resolveLegacyCheckoutShipping: vi.fn() }));
vi.mock('@/lib/affiliate/attribution', () => ({ resolveAffiliateAttribution: vi.fn() }));
vi.mock('@/lib/db', () => ({
  get db() { return databaseClient; },
}));

const url = process.env.SANDBOX_BOOKING_TEST_DATABASE_URL;
const database = 'legacy_atomic_' + randomUUID().replaceAll('-', '');
let admin: Connection;
let pool: Pool;
let databaseClient: ReturnType<typeof connect>;
let created = false;

function connect(p: Pool) {
  return drizzle(p, { schema, mode: 'default' });
}

const SHIPPING = { courierName: 'Test REG', courierCompany: 'test', courierType: 'reg', price: 2000 };
const INVOICE_OK = {
  id: 'legacy-fixture-invoice', invoiceUrl: 'https://example.test/invoice',
  expiryDate: new Date(Date.now() + 3600_000).toISOString(),
};

describe.skipIf(!url)('legacy checkout atomicity on disposable MySQL (CHK-ATOM-001)', () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || parsed.pathname !== '/sbx_booking_test') {
      throw new Error('Dedicated local sbx_booking_test required');
    }
    const options = { host: parsed.hostname, port: Number(parsed.port || 3306),
      user: decodeURIComponent(parsed.username), password: decodeURIComponent(parsed.password), timezone: 'Z' };
    admin = await mysql.createConnection(options);
    await admin.query('CREATE DATABASE ??', [database]);
    created = true;
    await admin.changeUser({ database });
    const { generateMySQLDrizzleJson, generateMySQLMigration } =
      createRequire(import.meta.url)('drizzle-kit/api') as typeof import('drizzle-kit/api');
    const empty = await generateMySQLDrizzleJson({});
    const current = await generateMySQLDrizzleJson(schema);
    for (const statement of await generateMySQLMigration(empty, current)) {
      await admin.query(statement);
    }
    pool = mysql.createPool({ ...options, database, connectionLimit: 6 });
    databaseClient = connect(pool);
    await databaseClient.insert(schema.inventoryLocations).values({
      id: 1, code: 'TEST', name: 'Test', type: 'online', isOnlineDefault: true,
    });
    await databaseClient.insert(schema.memberTiers).values({ id: 1, name: 'Test' });
    await databaseClient.insert(schema.stores).values({ id: 1, name: 'Test', slug: 'test' });
  }, 60000);

  afterAll(async () => {
    await pool?.end();
    if (created) await admin.query('DROP DATABASE ??', [database]);
    await admin?.end();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  let nextId = 100;
  async function fixture(opts: { balanceForSecond?: boolean; voucher?: boolean; affiliate?: boolean } = {}) {
    const id = nextId;
    nextId += 10;
    const db = databaseClient;
    await db.insert(schema.users).values({ id, name: 'Test', email: `legacy-${id}@example.test`, password: 'fixture' });
    await db.insert(schema.addresses).values({
      id, userId: id, recipientName: 'Test', phone: '0000000000', address: 'Test address',
      province: 'Test', city: 'Test', district: 'Test', postalCode: '00000',
    });
    const productIds = [id, id + 1];
    await db.insert(schema.products).values(productIds.map(productId => ({
      id: productId, name: `Item ${productId}`, slug: `legacy-item-${productId}`, price: '10000', stock: 5, weight: 100,
    })));
    await db.insert(schema.cartItems).values(productIds.map(productId => ({ userId: id, productId, quantity: 2 })));
    await db.insert(schema.inventoryBalances).values(
      (opts.balanceForSecond === false ? [productIds[0]] : productIds).map(productId => ({
        locationId: 1, productId, quantity: 5,
      })),
    );
    await db.insert(schema.memberships).values({ id, userId: id, tierId: 1, points: 50 });
    let clickId: number | null = null;
    if (opts.voucher) {
      await db.insert(schema.vouchers).values({ id, code: `LEG-${id}`, type: 'fixed', value: 5000,
        minSpend: 0, audience: 'new_user' });
      await db.insert(schema.userVouchers).values({ id, userId: id, voucherId: id });
    }
    if (opts.affiliate) {
      const affiliateUser = id + 5;
      await db.insert(schema.users).values({ id: affiliateUser, name: 'Aff', email: `aff-${affiliateUser}@example.test`, password: 'fixture' });
      await db.insert(schema.affiliates).values({ id, userId: affiliateUser, code: `AFF${id}`, status: 'active' });
      const [click] = await db.insert(schema.affiliateClicks).values({ affiliateId: id, visitorId: randomUUID() });
      clickId = Number(click.insertId);
    }
    vi.mocked(resolveLegacyCheckoutShipping).mockResolvedValue({ ok: true, shipping: SHIPPING });
    vi.mocked(getApiUser).mockResolvedValue({ id, name: 'Test', email: `legacy-${id}@example.test`, phone: null, role: 'customer' });
    vi.mocked(auth).mockResolvedValue({ user: { id: String(id) } } as never);
    vi.mocked(resolveAffiliateAttribution).mockResolvedValue(clickId === null ? null : {
      affiliateId: id, affiliateCode: `AFF${id}`, affiliateLinkId: null, affiliateClickId: clickId,
    });
    return { id, productIds, clickId };
  }

  async function state(data: Awaited<ReturnType<typeof fixture>>) {
    const db = databaseClient;
    const orders = await db.select().from(schema.orders).where(eq(schema.orders.userId, data.id));
    const orderIds = orders.map(o => o.id);
    const byOrder = <T>(rows: T[]) => rows;
    return {
      orders,
      items: orderIds.length ? byOrder(await db.select().from(schema.orderItems).where(inArray(schema.orderItems.orderId, orderIds))) : [],
      shippings: orderIds.length ? await db.select().from(schema.shippings).where(inArray(schema.shippings.orderId, orderIds)) : [],
      invoices: orderIds.length ? await db.select().from(schema.invoices).where(inArray(schema.invoices.orderId, orderIds)) : [],
      logs: orderIds.length ? await db.select().from(schema.orderStatusLogs).where(inArray(schema.orderStatusLogs.orderId, orderIds)) : [],
      cart: await db.select().from(schema.cartItems).where(eq(schema.cartItems.userId, data.id)),
      products: await db.select().from(schema.products).where(inArray(schema.products.id, data.productIds)),
      balances: await db.select().from(schema.inventoryBalances).where(inArray(schema.inventoryBalances.productId, data.productIds)),
      movements: await db.select().from(schema.inventoryMovements).where(inArray(schema.inventoryMovements.productId, data.productIds)),
      membership: (await db.select().from(schema.memberships).where(eq(schema.memberships.userId, data.id)))[0],
      ledger: await db.select().from(schema.pointsLedger).where(eq(schema.pointsLedger.membershipId, data.id)),
      grants: await db.select().from(schema.userVouchers).where(eq(schema.userVouchers.userId, data.id)),
      clicks: data.clickId === null ? [] : await db.select().from(schema.affiliateClicks).where(eq(schema.affiliateClicks.id, data.clickId)),
    };
  }

  function apiRequest(addressId: number) {
    return new Request('http://localhost/api/orders', {
      method: 'POST',
      body: JSON.stringify({ addressId, courierName: 'Test REG', courierCompany: 'test', courierType: 'reg', courierPrice: 2000 }),
    });
  }

  function webForm(addressId: number, extra: Record<string, string> = {}) {
    const form = new FormData();
    form.set('addressId', String(addressId));
    form.set('courierCompany', 'test');
    form.set('courierType', 'reg');
    form.set('courierPrice', '2000');
    for (const [key, value] of Object.entries(extra)) form.set(key, value);
    return form;
  }

  it('API: commits order, items, shipping, stock, cart clear and invoice together on success', async () => {
    const data = await fixture();
    vi.mocked(createInvoice).mockResolvedValue(INVOICE_OK);

    const response = await apiCreateOrder(apiRequest(data.id));
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.data.paymentUrl).toBe(INVOICE_OK.invoiceUrl);

    const s = await state(data);
    expect(s.orders).toHaveLength(1);
    expect(s.orders[0].status).toBe('waiting_payment');
    expect(Number(s.orders[0].total)).toBe(42000);
    expect(s.items).toHaveLength(2);
    expect(s.shippings).toHaveLength(1);
    expect(s.invoices).toHaveLength(1);
    expect(s.cart).toHaveLength(0);
    expect(s.products.map(p => p.stock)).toEqual([3, 3]);
    expect(s.balances.map(b => b.quantity)).toEqual([3, 3]);
    expect(s.movements.map(m => m.quantityDelta)).toEqual([-2, -2]);
  });

  it('API: Xendit failure returns 502 (not 201) and voids the order, restoring stock and cart', async () => {
    const data = await fixture();
    vi.mocked(createInvoice).mockRejectedValue(new Error('xendit down'));

    const response = await apiCreateOrder(apiRequest(data.id));
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body).toMatchObject({ success: false, code: 'PAYMENT_INVOICE_FAILED' });
    expect(body.data).toBeUndefined();

    const s = await state(data);
    expect(s.orders).toHaveLength(1);
    expect(s.orders[0].status).toBe('cancelled');
    expect(s.invoices).toHaveLength(0);
    expect(s.logs).toEqual([expect.objectContaining({
      fromStatus: 'waiting_payment', toStatus: 'cancelled', changedBy: 'system:checkout',
    })]);
    expect(s.products.map(p => p.stock)).toEqual([5, 5]);
    expect(s.balances.map(b => b.quantity)).toEqual([5, 5]);
    expect(s.cart.map(c => [c.productId, c.quantity]).sort()).toEqual(data.productIds.map(id => [id, 2]));
  });

  it('API: a failing step inside the commit writes nothing at all (full rollback)', async () => {
    const data = await fixture({ balanceForSecond: false });
    vi.mocked(createInvoice).mockResolvedValue(INVOICE_OK);

    const response = await apiCreateOrder(apiRequest(data.id));
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('STOCK_BALANCE_MISSING');
    expect(createInvoice).not.toHaveBeenCalled();

    const s = await state(data);
    expect(s.orders).toHaveLength(0);
    expect(s.movements).toHaveLength(0);
    expect(s.products.map(p => p.stock)).toEqual([5, 5]);
    expect(s.balances.map(b => b.quantity)).toEqual([5]);
    expect(s.cart).toHaveLength(2);
    const orphanItems = await databaseClient.select().from(schema.orderItems)
      .where(inArray(schema.orderItems.productId, data.productIds));
    expect(orphanItems).toHaveLength(0);
  });

  it('API: missing local invoice row expires the provider invoice and voids the order', async () => {
    const data = await fixture();
    vi.mocked(createInvoice).mockResolvedValue({ ...INVOICE_OK, id: `orphan-${data.id}` });
    const original = databaseClient.insert.bind(databaseClient);
    vi.spyOn(databaseClient, 'insert').mockImplementation(((table: unknown) => {
      if (table === schema.invoices) throw new Error('invoice row insert failed');
      return original(table as never);
    }) as never);

    const response = await apiCreateOrder(apiRequest(data.id));
    expect(response.status).toBe(502);
    expect(expireInvoice).toHaveBeenCalledWith(`orphan-${data.id}`);
    const s = await state(data);
    expect(s.orders[0].status).toBe('cancelled');
    expect(s.products.map(p => p.stock)).toEqual([5, 5]);
    expect(s.cart).toHaveLength(2);
  });

  it('API: concurrent double submit creates exactly one order and deducts stock once', async () => {
    const data = await fixture();
    vi.mocked(createInvoice).mockResolvedValue(INVOICE_OK);

    const [a, b] = await Promise.all([apiCreateOrder(apiRequest(data.id)), apiCreateOrder(apiRequest(data.id))]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 409]);

    const s = await state(data);
    expect(s.orders).toHaveLength(1);
    expect(s.products.map(p => p.stock)).toEqual([3, 3]);
    expect(s.movements).toHaveLength(2);
  });

  it('web: voucher, points and affiliate click commit with the order on success', async () => {
    const data = await fixture({ voucher: true, affiliate: true });
    vi.mocked(createInvoice).mockResolvedValue(INVOICE_OK);

    const result = await createOrder(null, webForm(data.id, { voucherCode: `LEG-${data.id}`, pointsToRedeem: '10' }));
    expect(result).toMatchObject({ success: true, paymentUrl: INVOICE_OK.invoiceUrl });

    const s = await state(data);
    expect(s.orders).toHaveLength(1);
    const order = s.orders[0];
    expect(order.pointsRedeemed).toBe(10);
    expect(s.grants[0]).toMatchObject({ status: 'reserved', reservedOrderId: order.id });
    expect(s.membership.points).toBe(40);
    expect(s.ledger).toEqual([expect.objectContaining({ orderId: order.id, delta: -10, reason: 'order_redeem' })]);
    expect(s.clicks[0].convertedOrderId).toBe(order.id);
    expect(s.invoices).toHaveLength(1);
    expect(s.cart).toHaveLength(0);
  });

  it('web: Xendit failure returns success:false and restores voucher, points, click, stock and cart', async () => {
    const data = await fixture({ voucher: true, affiliate: true });
    vi.mocked(createInvoice).mockRejectedValue(new Error('xendit down'));

    const result = await createOrder(null, webForm(data.id, { voucherCode: `LEG-${data.id}`, pointsToRedeem: '10' }));
    expect(result.success).toBe(false);
    expect(result).toMatchObject({ code: 'PAYMENT_INVOICE_FAILED' });
    expect((result as { paymentUrl?: string }).paymentUrl).toBeUndefined();

    const s = await state(data);
    expect(s.orders[0].status).toBe('cancelled');
    expect(s.grants[0]).toMatchObject({ status: 'available', reservedOrderId: null });
    expect(s.membership.points).toBe(50);
    expect(s.ledger.map(l => l.delta).sort((x, y) => x - y)).toEqual([-10, 10]);
    expect(s.clicks[0].convertedOrderId).toBeNull();
    expect(s.products.map(p => p.stock)).toEqual([5, 5]);
    expect(s.cart).toHaveLength(2);
    expect(s.invoices).toHaveLength(0);
  });

  it('web: points changed between validation and commit rolls back the whole order', async () => {
    const data = await fixture({ voucher: true });
    vi.mocked(createInvoice).mockResolvedValue(INVOICE_OK);
    // Another device spends the points after validation reads them.
    vi.mocked(resolveAffiliateAttribution).mockImplementation(async () => {
      await databaseClient.update(schema.memberships).set({ points: 0 }).where(eq(schema.memberships.id, data.id));
      return null;
    });

    const result = await createOrder(null, webForm(data.id, { voucherCode: `LEG-${data.id}`, pointsToRedeem: '10' }));
    expect(result).toMatchObject({ success: false, code: 'POINTS_CHANGED' });

    const s = await state(data);
    expect(s.orders).toHaveLength(0);
    expect(s.grants[0].status).toBe('available');
    expect(s.products.map(p => p.stock)).toEqual([5, 5]);
    expect(s.cart).toHaveLength(2);
    expect(createInvoice).not.toHaveBeenCalled();
  });
});
