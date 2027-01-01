// app/(admin)/layout.tsx
import { auth } from '@/lib/auth';
import { redirect } from 'next/navigation';
import { AdminSidebar, SidebarProvider } from '@/components/admin/AdminSidebar';
import { AdminHeader } from '@/components/admin/AdminHeader';
import { NuqsAdapter } from 'nuqs/adapters/next/app';
import { Toaster } from 'sonner';

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();

  if (!session) redirect('/login');
  if (session.user.role === 'cashier') redirect('/pos');
  if (session.user.role !== 'admin' && session.user.role !== 'inventory_staff') redirect('/login');

  return (
    <NuqsAdapter>
      <SidebarProvider>
        {/* color-scheme dark: kontrol bawaan browser (ikon kalender, dropdown, scrollbar)
            ikut gelap, sehingga ikon tanggal di input date/datetime terlihat jelas. */}
        <div className="min-h-screen bg-background [color-scheme:dark]">
          <AdminSidebar userRole={session.user.role} />
          <div className="lg:pl-[250px]">
            <AdminHeader user={session.user} />
            <main className="p-4 md:p-6">
              {children}
            </main>
          </div>
        </div>
        <Toaster richColors position="top-right" />
      </SidebarProvider>
    </NuqsAdapter>
  );
}
