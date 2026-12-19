import { loadTrustedCheckoutSelection } from './fresh-quote-service';

/**
 * Server-trusted shipping for the legacy checkout paths
 * (web Server Action `createOrder` and `POST /api/orders`).
 *
 * The client may only *select* a courier/service and echo the price it was
 * shown. The amount charged always comes from a fresh Biteship quote built
 * from server-owned state (owned address, current cart, store origin, active
 * couriers). Any mismatch fails closed before an order is written.
 */
export type LegacyCheckoutShipping = {
  courierName: string;
  courierCompany: string;
  courierType: string;
  price: number;
};

export type LegacyShippingResolution =
  | { ok: true; shipping: LegacyCheckoutShipping }
  | { ok: false; status: number; code: string; error: string };

export type LegacyShippingSelectionInput = {
  courierCompany: unknown;
  courierType: unknown;
  courierPrice: unknown;
};

const INVALID_SELECTION = {
  ok: false as const,
  status: 400,
  code: 'invalid_courier_selection',
  error: 'Pilihan kurir tidak valid. Pilih ulang kurir.',
};

/** Parses the client echo of the displayed price without trusting it. */
export function parseCourierSelection(input: LegacyShippingSelectionInput) {
  const courierCompany = typeof input.courierCompany === 'string' ? input.courierCompany.trim() : '';
  const courierType = typeof input.courierType === 'string' ? input.courierType.trim() : '';
  const raw = input.courierPrice;
  const courierPrice = typeof raw === 'number' ? raw
    : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim())
    : Number.NaN;
  if (!courierCompany || !courierType ||
      !Number.isSafeInteger(courierPrice) || courierPrice < 0) return null;
  return { courierCompany, courierType, courierPrice };
}

export function legacyShippingFailure(reason: string): Extract<LegacyShippingResolution, { ok: false }> {
  switch (reason) {
    case 'address':
      return { ok: false, status: 400, code: reason, error: 'Alamat tidak ditemukan atau bukan milik Anda' };
    case 'cart':
      return { ok: false, status: 400, code: reason, error: 'Keranjang kosong' };
    case 'rate_changed':
      return { ok: false, status: 409, code: reason, error: 'Tarif pengiriman berubah. Pilih ulang kurir sebelum membayar.' };
    case 'invalid_weight_or_coordinates':
      return {
        ok: false, status: 422, code: reason,
        error: 'Berat produk atau koordinat alamat belum valid. Perbarui data sebelum checkout.',
      };
    default:
      return {
        ok: false, status: 503, code: reason,
        error: 'Pengiriman belum tersedia. Coba lagi beberapa saat.',
      };
  }
}

export async function resolveLegacyCheckoutShipping(
  userId: number,
  addressId: number,
  input: LegacyShippingSelectionInput,
): Promise<LegacyShippingResolution> {
  const selection = parseCourierSelection(input);
  if (!selection) return INVALID_SELECTION;

  let result: Awaited<ReturnType<typeof loadTrustedCheckoutSelection>>;
  try {
    result = await loadTrustedCheckoutSelection(userId, addressId, selection);
  } catch {
    // Provider/network failure: never fall back to the client price.
    return legacyShippingFailure('provider');
  }
  if (!result.ok) return legacyShippingFailure(result.reason);

  const { selected } = result;
  return {
    ok: true,
    shipping: {
      courierName: `${selected.courierName} ${selected.courierServiceName}`.trim(),
      courierCompany: selected.courierCompany,
      courierType: selected.courierType,
      price: selected.price,
    },
  };
}
