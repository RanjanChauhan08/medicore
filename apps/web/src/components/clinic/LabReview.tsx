'use client';

import Link from 'next/link';
import { useSession } from '@/components/providers/SessionContext';
import { ActionButton, Empty, Status } from '@/components/shared';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { Table } from '@/components/ui/Table';
import { formatDateTime } from '@/lib/format';
import { useData } from '@/lib/queries';
import type { LabOrder } from '@/lib/types';

/** Doctors review and verify results of the tests they ordered; nurses see their department's orders. */
export function LabReview() {
  const { role } = useSession();
  const list = useData<LabOrder[]>('lab-orders?status=ordered,collected,in_progress,resulted', { refetchInterval: 15_000 });
  return (
    <Card title={role === 'doctor' ? 'My lab orders' : 'Lab orders (department / care team)'}>
      <QueryState isLoading={list.isLoading} error={list.error}>
        {list.data?.length ? (
          <Table caption="Lab orders" head={['Patient', 'Test', 'Priority', 'Result', 'Status', '']}>
            {list.data.map((o) => (
              <tr key={o.id}>
                <td className="px-3 py-2">
                  <Link className="text-indigo-700 underline" href={`/clinic/patients/${o.patient_id}`}>
                    {o.patient_name}
                  </Link>
                  <div className="font-mono text-xs text-slate-500">{o.mrn}</div>
                </td>
                <td className="px-3 py-2">
                  {o.test_name}
                  <div className="font-mono text-xs text-slate-500">{o.accession_number}</div>
                </td>
                <td className="px-3 py-2">
                  <Status value={o.priority} />
                </td>
                <td className="px-3 py-2">
                  {o.value !== null ? (
                    <>
                      {Number(o.value)} {o.result_unit} <Status value={o.flag} />
                      <div className="text-xs text-slate-500">{formatDateTime(o.resulted_at)}</div>
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="px-3 py-2">
                  <Status value={o.status} />
                </td>
                <td className="px-3 py-2">
                  {o.status === 'resulted' && role === 'doctor' && <ActionButton path={`lab-orders/${o.id}/verify`}>Verify</ActionButton>}
                  {o.status === 'ordered' && role === 'nurse' && (
                    <ActionButton path={`lab-orders/${o.id}/collect`} body={{ accessionNumber: o.accession_number }}>
                      Mark collected
                    </ActionButton>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No open lab orders.</Empty>
        )}
      </QueryState>
    </Card>
  );
}
