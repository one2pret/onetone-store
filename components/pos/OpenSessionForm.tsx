"use client";

// components/pos/OpenSessionForm.tsx
// Form buka sesi kasir — input modal awal (uang di laci).
// Ini tampil kalau kasir belum punya sesi aktif.
// Daftar Sales Event diperbarui sendiri (berkala, saat tab/aplikasi kembali
// aktif, atau lewat tombol) supaya event yang baru diaktifkan admin muncul
// tanpa memuat ulang halaman, termasuk di dalam WebView APK kasir.

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import { openSession } from "@/app/actions/pos-sessions";
import { getActiveSalesEvents } from "@/app/actions/sales-events";
import { formatRupiah } from "@/lib/utils";
import { Calculator, Printer, Wallet, User, RefreshCw } from "lucide-react";

const QUICK_AMOUNTS = [0, 50000, 100000, 200000, 500000, 1000000];
/** Jeda pembaruan otomatis daftar event selama form terlihat. */
export const SALES_EVENT_REFRESH_MS = 30_000;

type SalesEventOption = { id: number; code: string; name: string; venueName: string | null; inventoryLocationId: number | null };

interface Props {
  cashierName?: string;
  locations: { id: number; name: string; code: string }[];
  salesEvents?: SalesEventOption[];
}

export function OpenSessionForm({ cashierName, locations, salesEvents = [] }: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [openingCash, setOpeningCash] = useState<string>("0");
  const [notes, setNotes] = useState("");
  const [locationId, setLocationId] = useState(locations[0]?.id ?? 0);
  const [salesEventId, setSalesEventId] = useState(0);
  const [events, setEvents] = useState<SalesEventOption[]>(salesEvents);
  const [refreshingEvents, setRefreshingEvents] = useState(false);
  const selectedEventRef = useRef(0);
  const refreshInFlight = useRef(false);

  useEffect(() => { selectedEventRef.current = salesEventId; }, [salesEventId]);

  const refreshEvents = useCallback(async (manual = false) => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    if (manual) setRefreshingEvents(true);
    try {
      const next = await getActiveSalesEvents();
      setEvents(next);
      const selected = selectedEventRef.current;
      if (selected && !next.some(item => item.id === selected)) {
        setSalesEventId(0);
        toast.error("Event yang dipilih sudah tidak aktif. Pilih event lain atau penjualan reguler.");
      } else if (manual) {
        toast.success(next.length ? `Daftar event diperbarui (${next.length} event aktif)` : "Daftar event diperbarui. Belum ada event aktif.");
      }
    } catch {
      // Koneksi putus atau aplikasi baru dirilis: biarkan daftar lama, coba lagi nanti.
      if (manual) toast.error("Daftar event belum dapat diperbarui. Periksa koneksi lalu coba lagi.");
    } finally {
      refreshInFlight.current = false;
      if (manual) setRefreshingEvents(false);
    }
  }, []);

  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") void refreshEvents();
    };
    const timer = window.setInterval(refreshIfVisible, SALES_EVENT_REFRESH_MS);
    window.addEventListener("focus", refreshIfVisible);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshIfVisible);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [refreshEvents]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(openingCash);
    if (Number.isNaN(amount) || amount < 0) {
      toast.error("Modal awal tidak valid");
      return;
    }

    startTransition(async () => {
      const result = await openSession({
        locationId,
        salesEventId: salesEventId || undefined,
        openingCash: amount,
        notes: notes || undefined,
      });
      if (result.success) {
        toast.success("Sesi kasir dibuka");
        router.refresh();
      } else {
        toast.error(result.error ?? "Gagal buka sesi");
        // Event bisa saja baru dinonaktifkan atau periodenya habis.
        if (salesEventId) void refreshEvents();
      }
    });
  }

  return (
    <div className="flex-1 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-slate-200 p-6 md:p-8">
        <div className="text-center mb-6">
          <div className="w-14 h-14 mx-auto mb-3 rounded-2xl bg-primary/10 flex items-center justify-center">
            <Calculator className="w-7 h-7 text-primary" />
          </div>
          <h1 className="text-xl md:text-2xl font-bold text-slate-900">Buka Kasir</h1>
          <p className="text-sm text-slate-500 mt-1">
            Masuk sebagai {cashierName || "kasir"} dan masukkan modal awal
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
            <User className="h-4 w-4 text-slate-500" />
            <div>
              <p className="text-xs text-slate-500">Kasir bertugas</p>
              <p className="text-sm font-semibold text-slate-800">{cashierName || "Akun kasir"}</p>
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <label htmlFor="salesEventId" className="block text-sm font-medium text-slate-700">Sales Event / Bazaar</label>
              <button
                type="button"
                onClick={() => void refreshEvents(true)}
                disabled={refreshingEvents}
                aria-busy={refreshingEvents}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <RefreshCw className={`h-3.5 w-3.5${refreshingEvents ? " animate-spin" : ""}`} aria-hidden="true" />
                {refreshingEvents ? "Memperbarui..." : "Perbarui daftar event"}
              </button>
            </div>
            <select id="salesEventId" value={salesEventId} onChange={event => {
              const selectedId = Number(event.target.value);
              setSalesEventId(selectedId);
              const defaultLocationId = events.find(item => item.id === selectedId)?.inventoryLocationId;
              if (defaultLocationId && locations.some(location => location.id === defaultLocationId)) setLocationId(defaultLocationId);
            }} className="min-h-11 w-full rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm font-medium text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              <option value={0}>Penjualan reguler (tanpa event)</option>
              {events.map(event => <option key={event.id} value={event.id}>{event.name} · {event.code}</option>)}
            </select>
            <p className="mt-1.5 text-xs text-slate-600">
              {events.length
                ? "Hanya event berstatus Aktif yang periodenya sedang berjalan yang bisa dipilih. Event sesi tidak dapat diganti; tutup sesi dan buka sesi baru untuk berpindah event."
                : "Belum ada event yang bisa dipilih. Event muncul di sini setelah admin mengubah statusnya menjadi Aktif dan jam mulainya (WIB) sudah lewat. Sesi reguler tetap dapat dibuka."}
              {" "}Daftar ini diperbarui otomatis.
            </p>
          </div>

          <div>
            <label htmlFor="locationId" className="mb-2 block text-sm font-medium text-slate-700">Lokasi stok POS</label>
            <select id="locationId" value={locationId} onChange={e => setLocationId(Number(e.target.value))} required className="w-full rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm font-medium outline-none focus:border-primary">
              {locations.length === 0 && <option value={0}>Belum ada lokasi POS aktif</option>}
              {locations.map(location => <option key={location.id} value={location.id}>{location.name} · {location.code}</option>)}
            </select>
            <p className="mt-1.5 text-xs text-slate-600">Lokasi sumber stok sesi. Lokasi default event dapat disesuaikan dengan stok yang digunakan.</p>
          </div>

          {/* Modal awal */}
          <div>
            <label htmlFor="openingCash" className="block text-sm font-medium text-slate-700 mb-2">
              <Wallet className="w-4 h-4 inline mr-1 -mt-0.5" />
              Modal Awal (Rp)
            </label>
            <input
              id="openingCash"
              type="number"
              inputMode="numeric"
              min={0}
              step={1000}
              value={openingCash}
              onChange={(e) => setOpeningCash(e.target.value)}
              onWheel={(e) => e.currentTarget.blur()}
              className="w-full px-4 py-3 text-lg font-semibold bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition"
              placeholder="0"
            />
            <p className="mt-1.5 text-xs text-slate-500">
              {formatRupiah(Number(openingCash) || 0)}
            </p>

            {/* Quick amounts */}
            <div className="mt-3 grid grid-cols-3 gap-2">
              {QUICK_AMOUNTS.map((amt) => (
                <button
                  type="button"
                  key={amt}
                  onClick={() => setOpeningCash(String(amt))}
                  className="px-2 py-2 text-xs font-medium rounded-lg bg-slate-100 text-slate-700 hover:bg-primary/10 hover:text-primary transition"
                >
                  {amt === 0 ? "Kosong" : formatRupiah(amt)}
                </button>
              ))}
            </div>
          </div>

          {/* Notes */}
          <div>
            <label htmlFor="notes" className="block text-sm font-medium text-slate-700 mb-2">
              Catatan (opsional)
            </label>
            <textarea
              id="notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-4 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition resize-none"
              placeholder="Misal: shift pagi, kasir A"
            />
          </div>

          <button
            type="submit"
            disabled={isPending || !locationId}
            className="w-full py-3.5 bg-primary text-primary-foreground font-semibold rounded-lg shadow-lg shadow-primary/20 hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition"
          >
            {isPending ? "Membuka..." : "Mulai Sesi Kasir"}
          </button>
          <Link
            href="/pos/test-print"
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            <Printer className="h-4 w-4" />
            Test Print 58 mm
          </Link>
        </form>
      </div>
    </div>
  );
}
