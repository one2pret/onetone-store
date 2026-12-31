import { redirect } from "next/navigation";
import { requirePosAdmin } from "@/lib/pos-auth";

// Sales Event / Bazaar punya menu sendiri (sebelumnya di bawah Laporan).
// Pengelolaan event tetap khusus admin POS.
export default async function SalesEventsLayout({ children }: { children: React.ReactNode }) {
  const auth = await requirePosAdmin();
  if (!auth.ok) redirect("/login");
  return children;
}
