import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { salesEvents } from "@/lib/db/schema";

const mocks = vi.hoisted(() => ({ open: vi.fn(), create: vi.fn(), update: vi.fn(), list: vi.fn(), active: vi.fn(), refresh: vi.fn(), redirect: vi.fn(), toast: vi.fn() }));
vi.mock("@/app/actions/pos-sessions", () => ({ openSession: mocks.open }));
vi.mock("@/app/actions/sales-events", () => ({ createSalesEvent: mocks.create, updateSalesEvent: mocks.update, getSalesEventsAdminData: mocks.list, getActiveSalesEvents: mocks.active }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }), redirect: mocks.redirect }));
vi.mock("sonner", () => ({ toast: { success: mocks.toast, error: mocks.toast } }));

import { OpenSessionForm, SALES_EVENT_REFRESH_MS } from "@/components/pos/OpenSessionForm";
import { SalesEventForm } from "@/app/(admin)/dashboard/sales-events/_components/SalesEventForm";
import SalesEventsPage from "@/app/(admin)/dashboard/sales-events/page";
import LegacySalesEventsPage from "@/app/(admin)/dashboard/reports/events/page";

const locations = [{ id: 7, name: "POS A", code: "POS-A", isActive: true }, { id: 8, name: "POS B", code: "POS-B", isActive: true }];
const event: typeof salesEvents.$inferSelect = { id: 10, code: "BAZAR", name: "Bazar Bandung", status: "active", startsAt: new Date("2026-10-12T02:00:15Z"), endsAt: new Date("2026-10-12T10:00:15Z"),
  venueName: "Bandung", inventoryLocationId: 8, notes: null, createdByUserId: 1, createdAt: new Date(), updatedAt: new Date() };

describe("sales event interfaces", () => {
  beforeEach(() => {
    cleanup();
    vi.resetAllMocks();
    mocks.open.mockResolvedValue({ success: true, sessionId: 1 });
    mocks.create.mockResolvedValue({ success: true, eventId: 10 });
    mocks.update.mockResolvedValue({ success: true, eventId: 10 });
    mocks.list.mockResolvedValue({ events: [], locations, total: 0, page: 1, pageSize: 25 });
    mocks.active.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("defaults to a regular session and works without any event", async () => {
    render(<OpenSessionForm locations={locations} cashierName="Kasir A" />);
    expect(screen.getByLabelText("Sales Event / Bazaar")).toHaveValue("0");
    fireEvent.click(screen.getByRole("button", { name: "Mulai Sesi Kasir" }));
    await waitFor(() => expect(mocks.open).toHaveBeenCalledWith({ locationId: 7, salesEventId: undefined, openingCash: 0, notes: undefined }));
  });

  it("uses the event default stock location but permits an explicit alternative", async () => {
    render(<OpenSessionForm locations={locations} salesEvents={[event]} />);
    fireEvent.change(screen.getByLabelText("Sales Event / Bazaar"), { target: { value: "10" } });
    expect(screen.getByLabelText("Lokasi stok POS")).toHaveValue("8");
    fireEvent.change(screen.getByLabelText("Lokasi stok POS"), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "Mulai Sesi Kasir" }));
    await waitFor(() => expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ locationId: 7, salesEventId: 10 })));
  });

  it("does not silently select an unavailable default location", () => {
    render(<OpenSessionForm locations={locations} salesEvents={[{ ...event, inventoryLocationId: 999 }]} />);
    fireEvent.change(screen.getByLabelText("Sales Event / Bazaar"), { target: { value: "10" } });
    expect(screen.getByLabelText("Lokasi stok POS")).toHaveValue("7");
  });

  it("creates an event and displays actual success feedback", async () => {
    render(<SalesEventForm locations={locations} />);
    fireEvent.change(screen.getByLabelText("Kode event"), { target: { value: "BAZAR" } });
    fireEvent.change(screen.getByLabelText("Nama event"), { target: { value: "Bazar Bandung" } });
    fireEvent.change(screen.getByLabelText("Mulai (WIB)"), { target: { value: "2026-10-12T09:00" } });
    fireEvent.change(screen.getByLabelText("Selesai (WIB)"), { target: { value: "2026-10-12T17:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Buat event" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ code: "BAZAR", inventoryLocationId: null, status: "active" })));
    expect(await screen.findByRole("status")).toHaveTextContent("Event dibuat dan aktif");
  });

  it("still allows saving a new event as Draft on purpose", async () => {
    render(<SalesEventForm locations={locations} />);
    expect(screen.getByLabelText("Status")).toHaveValue("active");
    fireEvent.change(screen.getByLabelText("Kode event"), { target: { value: "BAZAR2" } });
    fireEvent.change(screen.getByLabelText("Nama event"), { target: { value: "Bazar Draft" } });
    fireEvent.change(screen.getByLabelText("Mulai (WIB)"), { target: { value: "2026-10-12T09:00" } });
    fireEvent.change(screen.getByLabelText("Selesai (WIB)"), { target: { value: "2026-10-12T17:00" } });
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Buat event" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ code: "BAZAR2", status: "draft" })));
    expect(await screen.findByRole("status")).toHaveTextContent("Event dibuat sebagai Draft");
  });

  it("freezes used metadata and preserves seconds when submitting a status change", async () => {
    render(<SalesEventForm event={event} used locations={locations} />);
    expect(screen.getByLabelText("Nama event")).toBeDisabled();
    expect(screen.getByLabelText("Mulai (WIB)")).toHaveValue("2026-10-12T09:00:15.000");
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "closed" } });
    fireEvent.click(screen.getByRole("button", { name: "Simpan event" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(10, expect.objectContaining({ startsAt: "2026-10-12T09:00:15", name: event.name, inventoryLocationId: 8, status: "closed" })));
  });

  it("exposes server errors and prevents editing completed events", async () => {
    mocks.update.mockResolvedValueOnce({ success: false, error: "Tutup semua sesi POS event" });
    render(<SalesEventForm event={event} used locations={locations} />);
    fireEvent.click(screen.getByRole("button", { name: "Simpan event" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Tutup semua sesi");
    cleanup();
    render(<SalesEventForm event={{ ...event, status: "closed" }} used locations={locations} />);
    expect(screen.getByLabelText("Status")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Simpan event" })).not.toBeInTheDocument();
  });

  it("shows an honest empty state and links to the event revenue report", async () => {
    render(await SalesEventsPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText(/Belum ada event\. Buat event/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Kembali ke laporan" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Lihat laporan omzet event" })).toHaveAttribute("href", "/dashboard/reports/events/sales");
  });

  it("redirects the old Laporan address to the Sales Event menu", async () => {
    await LegacySalesEventsPage({ searchParams: Promise.resolve({}) });
    expect(mocks.redirect).toHaveBeenLastCalledWith("/dashboard/sales-events");
    await LegacySalesEventsPage({ searchParams: Promise.resolve({ page: "3" }) });
    expect(mocks.redirect).toHaveBeenLastCalledWith("/dashboard/sales-events?page=3");
    await LegacySalesEventsPage({ searchParams: Promise.resolve({ page: "x//evil" }) });
    expect(mocks.redirect).toHaveBeenLastCalledWith("/dashboard/sales-events");
  });

  it("provides server pagination and details for actual event records", async () => {
    mocks.list.mockResolvedValueOnce({ events: [{ event, locationName: "POS B", sessionCount: 2, openSessions: 1 }], locations, total: 26, page: 1, pageSize: 25 });
    render(await SalesEventsPage({ searchParams: Promise.resolve({ page: "1" }) }));
    expect(screen.getByText("2 sesi · 1 aktif")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Berikutnya" })).toHaveAttribute("href", "/dashboard/sales-events?page=2");
    expect(screen.getByText("Kelola detail dan status").closest("details")).toBeInTheDocument();
  });

  it("shows an event the admin activates later without reloading, via the refresh button", async () => {
    render(<OpenSessionForm locations={locations} />);
    expect(screen.queryByRole("option", { name: "Bazar Bandung · BAZAR" })).not.toBeInTheDocument();
    expect(screen.getByText(/Belum ada event yang bisa dipilih/)).toBeInTheDocument();
    mocks.active.mockResolvedValueOnce([event]);
    fireEvent.click(screen.getByRole("button", { name: "Perbarui daftar event" }));
    expect(await screen.findByRole("option", { name: "Bazar Bandung · BAZAR" })).toBeInTheDocument();
    expect(mocks.active).toHaveBeenCalledTimes(1);
  });

  it("refreshes the event list when the window regains focus", async () => {
    render(<OpenSessionForm locations={locations} />);
    mocks.active.mockResolvedValueOnce([event]);
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(await screen.findByRole("option", { name: "Bazar Bandung · BAZAR" })).toBeInTheDocument();
  });

  it("refreshes the event list periodically while the form is visible", async () => {
    vi.useFakeTimers();
    mocks.active.mockResolvedValue([event]);
    render(<OpenSessionForm locations={locations} />);
    expect(mocks.active).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(SALES_EVENT_REFRESH_MS); });
    expect(mocks.active).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("option", { name: "Bazar Bandung · BAZAR" })).toBeInTheDocument();
  });

  it("clears a selected event that is no longer active and keeps the old list on network errors", async () => {
    render(<OpenSessionForm locations={locations} salesEvents={[event]} />);
    fireEvent.change(screen.getByLabelText("Sales Event / Bazaar"), { target: { value: "10" } });
    mocks.active.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "Perbarui daftar event" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringMatching(/belum dapat diperbarui/)));
    expect(screen.getByLabelText("Sales Event / Bazaar")).toHaveValue("10");
    mocks.active.mockResolvedValueOnce([]);
    fireEvent.click(await screen.findByRole("button", { name: "Perbarui daftar event" }));
    await waitFor(() => expect(screen.getByLabelText("Sales Event / Bazaar")).toHaveValue("0"));
    expect(screen.queryByRole("option", { name: "Bazar Bandung · BAZAR" })).not.toBeInTheDocument();
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringMatching(/sudah tidak aktif/));
  });
});
