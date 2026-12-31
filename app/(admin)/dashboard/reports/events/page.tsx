import { redirect } from "next/navigation";

// Alamat lama. Pengelolaan Sales Event / Bazaar pindah ke menu sendiri
// (/dashboard/sales-events); laporan omzet tetap di /dashboard/reports/events/sales.
export default async function LegacySalesEventsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const params = await searchParams;
  const page = typeof params.page === "string" && /^\d{1,5}$/.test(params.page) ? params.page : null;
  redirect(page ? `/dashboard/sales-events?page=${page}` : "/dashboard/sales-events");
}
