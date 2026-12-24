import { beforeEach, describe, expect, it, vi } from 'vitest';

const select = vi.fn();
vi.mock('@/lib/db', () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => select() }) }) }) },
}));
vi.mock('@/lib/bitship', () => ({ getTracking: vi.fn() }));
vi.mock('@/lib/shipping-tracking-update', () => ({ applyConfirmedTracking: vi.fn() }));

import { POST } from '@/app/api/webhooks/bitship/route';
import { getTracking } from '@/lib/bitship';
import { applyConfirmedTracking } from '@/lib/shipping-tracking-update';

const post = (body: string) => POST(new Request('http://localhost/api/webhooks/bitship', { method: 'POST', body }));
const event = (status: unknown, order_id: unknown = 'TRK1') => post(JSON.stringify({ order_id, status }));
const remote = (status: string, id = 'TRK1') => ({ id, waybill_id: 'WB1', status, histories: [] });

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  select.mockReturnValue([{ id: 5 }]);
  vi.mocked(applyConfirmedTracking).mockResolvedValue('recorded');
});

describe('Biteship webhook', () => {
  it('applies the status read from the Biteship API, not the one in the body', async () => {
    vi.mocked(getTracking).mockResolvedValue(remote('picked'));
    const response = await event('delivered');
    expect(response.status).toBe(200);
    expect(getTracking).toHaveBeenCalledWith('TRK1');
    expect(applyConfirmedTracking).toHaveBeenCalledExactlyOnceWith(5, { status: 'picked', waybillId: 'WB1' });
  });

  it.each([['empty body', ''], ['empty object', '{}'], ['array', '[]'], ['null', 'null']])(
    'acknowledges %s without any lookup', async (_label, body) => {
      expect((await post(body)).status).toBe(200);
      expect(select).not.toHaveBeenCalled();
      expect(getTracking).not.toHaveBeenCalled();
    });

  it('ignores a non-string shipment reference', async () => {
    expect((await event('delivered', { $ne: null })).status).toBe(200);
    expect(select).not.toHaveBeenCalled();
  });

  it('does not call Biteship for an unknown shipment', async () => {
    select.mockReturnValue([]);
    expect((await event('delivered')).status).toBe(200);
    expect(getTracking).not.toHaveBeenCalled();
  });

  it.each([
    ['provider failure', () => vi.mocked(getTracking).mockRejectedValue(new Error('down'))],
    ['another shipment', () => vi.mocked(getTracking).mockResolvedValue(remote('delivered', 'OTHER'))],
    ['missing status', () => vi.mocked(getTracking).mockResolvedValue(remote(''))],
  ])('changes nothing and answers 503 on %s', async (_label, arrange) => {
    arrange();
    expect((await event('delivered')).status).toBe(503);
    expect(applyConfirmedTracking).not.toHaveBeenCalled();
  });

  it('answers 503 when the update cannot be committed', async () => {
    vi.mocked(getTracking).mockResolvedValue(remote('delivered'));
    vi.mocked(applyConfirmedTracking).mockRejectedValue(new Error('deadlock'));
    expect((await event('delivered')).status).toBe(503);
  });
});
