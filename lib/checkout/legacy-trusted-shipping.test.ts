import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./fresh-quote-service', () => ({
  loadTrustedCheckoutSelection: vi.fn(),
}));

import { loadTrustedCheckoutSelection } from './fresh-quote-service';
import {
  legacyShippingFailure,
  parseCourierSelection,
  resolveLegacyCheckoutShipping,
} from './legacy-trusted-shipping';

const load = loadTrustedCheckoutSelection as unknown as ReturnType<typeof vi.fn>;

describe('parseCourierSelection', () => {
  it('accepts a numeric or digit-string price echo', () => {
    expect(parseCourierSelection({ courierCompany: 'jne', courierType: 'reg', courierPrice: 9000 }))
      .toEqual({ courierCompany: 'jne', courierType: 'reg', courierPrice: 9000 });
    expect(parseCourierSelection({ courierCompany: ' jne ', courierType: 'reg', courierPrice: ' 9000 ' }))
      .toEqual({ courierCompany: 'jne', courierType: 'reg', courierPrice: 9000 });
  });

  it.each([
    ['negative', '-500000'],
    ['negative number', -1],
    ['fraction', '1500.5'],
    ['exponent', '1e3'],
    ['empty', ''],
    ['missing', null],
    ['not a number', 'abc'],
    ['unsafe integer', String(Number.MAX_SAFE_INTEGER + 2)],
  ])('rejects %s price', (_label, courierPrice) => {
    expect(parseCourierSelection({ courierCompany: 'jne', courierType: 'reg', courierPrice })).toBeNull();
  });

  it('rejects missing courier codes', () => {
    expect(parseCourierSelection({ courierCompany: '', courierType: 'reg', courierPrice: 1 })).toBeNull();
    expect(parseCourierSelection({ courierCompany: 'jne', courierType: null, courierPrice: 1 })).toBeNull();
  });
});

describe('resolveLegacyCheckoutShipping', () => {
  beforeEach(() => load.mockReset());

  it('returns the server-quoted price and names, never the client price', async () => {
    load.mockResolvedValueOnce({
      ok: true,
      snapshot: 'x',
      selected: {
        courierCompany: 'jne', courierType: 'reg', courierName: 'JNE', courierServiceName: 'Reguler', price: 9000,
      },
    });
    const result = await resolveLegacyCheckoutShipping(2, 5, {
      courierCompany: 'jne', courierType: 'reg', courierPrice: '9000',
    });
    expect(load).toHaveBeenCalledWith(2, 5, { courierCompany: 'jne', courierType: 'reg', courierPrice: 9000 });
    expect(result).toEqual({
      ok: true,
      shipping: { courierName: 'JNE Reguler', courierCompany: 'jne', courierType: 'reg', price: 9000 },
    });
  });

  it('does not call the provider for an invalid selection', async () => {
    const result = await resolveLegacyCheckoutShipping(2, 5, {
      courierCompany: 'jne', courierType: 'reg', courierPrice: '-1',
    });
    expect(result).toMatchObject({ ok: false, status: 400, code: 'invalid_courier_selection' });
    expect(load).not.toHaveBeenCalled();
  });

  it('maps a changed or tampered price to 409', async () => {
    load.mockResolvedValueOnce({ ok: false, reason: 'rate_changed' });
    const result = await resolveLegacyCheckoutShipping(2, 5, {
      courierCompany: 'jne', courierType: 'reg', courierPrice: 1,
    });
    expect(result).toMatchObject({ ok: false, status: 409, code: 'rate_changed' });
  });

  it('fails closed with 503 when the quote provider throws', async () => {
    load.mockRejectedValueOnce(new Error('Bitship API error (500)'));
    const result = await resolveLegacyCheckoutShipping(2, 5, {
      courierCompany: 'jne', courierType: 'reg', courierPrice: 9000,
    });
    expect(result).toMatchObject({ ok: false, status: 503, code: 'provider' });
  });
});

describe('legacyShippingFailure', () => {
  it.each([
    ['address', 400],
    ['cart', 400],
    ['rate_changed', 409],
    ['invalid_weight_or_coordinates', 422],
    ['origin', 503],
    ['couriers', 503],
  ])('maps %s to %i', (reason, status) => {
    expect(legacyShippingFailure(reason)).toMatchObject({ ok: false, status, code: reason });
  });
});
