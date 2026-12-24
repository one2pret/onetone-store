import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Settlement rules run against MySQL in tests/integration/legacy-order-settlement.test.ts;
// this file covers what the endpoint answers to Xendit.
const rows = vi.fn();
vi.mock('@/lib/db', () => {
  const chain: any = { then: (resolve: any, reject: any) => Promise.resolve().then(rows).then(resolve, reject) };
  for (const method of ['from', 'innerJoin', 'where', 'limit']) chain[method] = () => chain;
  return { db: { select: () => chain } };
});
vi.mock('@/lib/checkout/legacy-order-settlement', () => ({ settleLegacyInvoice: vi.fn() }));
vi.mock('@/lib/checkout/handle-sandbox-invoice-callback', () => ({ handleSandboxInvoiceCallback: vi.fn() }));

import { POST } from '@/app/api/webhooks/xendit/route';
import { settleLegacyInvoice } from '@/lib/checkout/legacy-order-settlement';

const CALLBACK = {
  id: 'inv_1', external_id: 'ORD250101ABCD', status: 'PAID', amount: 42000, paid_amount: 42000,
  currency: 'IDR', payment_method: 'BANK_TRANSFER', payment_channel: 'BCA',
};

function post(body: unknown, token: string | null = 'test_webhook_token') {
  return POST(new Request('http://localhost/api/webhooks/xendit', {
    method: 'POST',
    headers: token === null ? {} : { 'x-callback-token': token },
    body: JSON.stringify(body),
  }));
}

beforeEach(() => {
  vi.stubEnv('XENDIT_WEBHOOK_TOKEN', 'test_webhook_token');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  rows.mockReset().mockReturnValue([{ orderNumber: 'ORD250101ABCD' }]);
  vi.mocked(settleLegacyInvoice).mockReset().mockResolvedValue({ decision: 'paid', orderId: 1 });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Xendit webhook', () => {
  it.each(['wrong_token', null])('rejects callback token %s', async token => {
    expect((await post(CALLBACK, token)).status).toBe(401);
    expect(settleLegacyInvoice).not.toHaveBeenCalled();
  });

  it('passes the confirmed values to settlement', async () => {
    expect((await post(CALLBACK)).status).toBe(200);
    expect(settleLegacyInvoice).toHaveBeenCalledWith({
      xenditId: 'inv_1', status: 'PAID', amount: 42000, paidAmount: 42000, currency: 'IDR',
      externalId: 'ORD250101ABCD', paymentMethod: 'BANK_TRANSFER', paymentChannel: 'BCA',
    }, 'webhook:xendit');
  });

  it.each([['SETTLED', 'PAID'], ['EXPIRED', 'EXPIRED']])('maps %s to %s', async (status, expected) => {
    await post({ ...CALLBACK, status });
    expect(settleLegacyInvoice).toHaveBeenCalledWith(expect.objectContaining({ status: expected }), expect.anything());
  });

  it.each([
    ['duplicate', 200, { success: true }],
    ['conflict', 200, { code: 'manual_reconciliation_required' }],
    ['mismatch', 409, { success: false }],
  ] as const)('answers a %s settlement with %i', async (decision, status, body) => {
    vi.mocked(settleLegacyInvoice).mockResolvedValue({ decision, orderId: 1 });
    const res = await post(CALLBACK);
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject(body);
  });

  it('asks Xendit to retry when settlement fails', async () => {
    vi.mocked(settleLegacyInvoice).mockRejectedValue(new Error('deadlock'));
    const res = await post(CALLBACK);
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain('deadlock');
  });

  it('asks Xendit to retry when the database is unavailable', async () => {
    rows.mockImplementation(() => { throw new Error('db down'); });
    expect((await post(CALLBACK)).status).toBe(503);
  });

  it('ignores an invoice that belongs to nobody', async () => {
    rows.mockReturnValue([]);
    expect((await post(CALLBACK)).status).toBe(200);
    expect(settleLegacyInvoice).not.toHaveBeenCalled();
  });

  it('retries when the order exists but its invoice was never stored', async () => {
    rows.mockReturnValueOnce([]).mockReturnValueOnce([{ id: 1 }]);
    expect((await post(CALLBACK)).status).toBe(503);
  });

  it('never settles a sandbox order through the legacy path', async () => {
    rows.mockReturnValue([{ orderNumber: 'SBX-abc' }]);
    await post(CALLBACK);
    expect(settleLegacyInvoice).not.toHaveBeenCalled();
  });

  it('ignores unsupported callbacks but rejects a broken payment callback', async () => {
    expect((await post({})).status).toBe(200);
    expect((await post({ ...CALLBACK, status: 'PENDING' })).status).toBe(200);
    expect((await post({ ...CALLBACK, amount: 'banyak' })).status).toBe(400);
    expect(settleLegacyInvoice).not.toHaveBeenCalled();
  });
});
