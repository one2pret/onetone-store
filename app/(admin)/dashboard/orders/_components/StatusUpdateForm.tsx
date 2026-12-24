// app/(admin)/dashboard/orders/_components/StatusUpdateForm.tsx
'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { changeOrderStatus } from '@/app/actions/orders';
import { getNextStatuses } from '@/lib/order-status';
import { getStatusLabel } from '@/lib/utils';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { toast } from 'sonner';

interface Props {
  orderId: number;
  currentStatus: string;
}

export function StatusUpdateForm({ orderId, currentStatus }: Props) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  // 'cancelled' has its own CancelOrderButton; 'waiting_payment' (reopen an expired
  // order) needs stock and a new invoice, so only the customer's repay can do it.
  const nextStatuses = getNextStatuses(currentStatus)
    .filter(s => s !== 'cancelled' && s !== 'waiting_payment');

  async function handleStatusChange(newStatus: string) {
    setLoading(true);
    const result = await changeOrderStatus(orderId, newStatus);
    if (!result.success) {
      toast.error(result.error || 'Gagal update status');
    } else {
      toast.success('Status pesanan diperbarui');
    }
    router.refresh();
    setLoading(false);
  }

  if (nextStatuses.length === 0) {
    return (
      <p className="text-sm text-slate-500">
        Status <strong>{getStatusLabel(currentStatus)}</strong> tidak bisa diubah dari sini.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <Label>Ubah Status</Label>
      <div className="flex flex-wrap gap-2">
        {nextStatuses.map((status) => (
          <ConfirmDialog
            key={status}
            trigger={
              <Button variant="outline" size="sm" disabled={loading}>
                {getStatusLabel(status)}
              </Button>
            }
            title="Ubah Status Pesanan"
            description={`Ubah status pesanan dari "${getStatusLabel(currentStatus)}" ke "${getStatusLabel(status)}"?`}
            confirmLabel="Ya, Ubah"
            onConfirm={() => handleStatusChange(status)}
          />
        ))}
      </div>
    </div>
  );
}
