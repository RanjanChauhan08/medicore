'use client';

import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { Table } from '@/components/ui/Table';
import { Empty, Status } from '@/components/shared';
import { formatDate } from '@/lib/format';
import { useData } from '@/lib/queries';
import type { Invoice } from '@/lib/types';

export function PatientBills() {
  const bills = useData<Invoice[]>('invoices');
  return (
    <Card title="My bills (simulated)">
      <QueryState isLoading={bills.isLoading} error={bills.error}>
        {bills.data?.length ? (
          <Table caption="Bills" head={['Invoice', 'Issued', 'Due', 'Total', 'Outstanding', 'Status']}>
            {bills.data.map((b) => (
              <tr key={b.id}>
                <td className="px-3 py-2 font-mono text-xs">{b.invoiceNumber}</td>
                <td className="px-3 py-2">{formatDate(b.issuedAt)}</td>
                <td className="px-3 py-2">{formatDate(b.dueDate)}</td>
                <td className="px-3 py-2">₹{b.total}</td>
                <td className="px-3 py-2">₹{b.outstanding}</td>
                <td className="px-3 py-2">
                  <Status value={b.status} />
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No bills.</Empty>
        )}
      </QueryState>
      <p className="mt-2 text-xs text-slate-500">Billing is simulated. No real payment can be made here.</p>
    </Card>
  );
}
