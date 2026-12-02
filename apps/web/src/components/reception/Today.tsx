'use client';

import Link from 'next/link';
import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { Table } from '@/components/ui/Table';
import { ActionButton, Empty, Status } from '@/components/shared';
import { formatDateTime, today } from '@/lib/format';
import { useData } from '@/lib/queries';
import type { Appointment } from '@/lib/types';

/** The day list at the front desk: check in, mark no-shows, cancel. */
export function AppointmentDay({ allowCancel = true }: { allowCancel?: boolean }) {
  const [day, setDay] = useState(today());
  const from = new Date(`${day}T00:00:00`).toISOString();
  const to = new Date(new Date(`${day}T00:00:00`).getTime() + 86_400_000).toISOString();
  const list = useData<Appointment[]>(`appointments?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&limit=100`, {
    refetchInterval: 30_000,
  });
  return (
    <Card title="Appointments">
      <label htmlFor="day" className="text-sm font-medium">
        Day
      </label>
      <input id="day" type="date" value={day} onChange={(e) => setDay(e.target.value)} className={`${inputClassName} mb-3 max-w-xs`} />
      <QueryState isLoading={list.isLoading} error={list.error}>
        {list.data?.length ? (
          <Table caption="Appointments for the day" head={['Time', 'Patient', 'Doctor', 'Status', 'Actions']}>
            {list.data.map((a) => (
              <tr key={a.id}>
                <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(a.startsAt, a.timezone)}</td>
                <td className="px-3 py-2">
                  <Link className="text-indigo-700 underline" href={`/reception/patients/${a.patientId}`}>
                    {a.patientName}
                  </Link>
                  <div className="font-mono text-xs text-slate-500">{a.mrn}</div>
                </td>
                <td className="px-3 py-2">{a.providerName}</td>
                <td className="px-3 py-2">
                  <Status value={a.status} />
                </td>
                <td className="space-x-2 px-3 py-2">
                  {a.status === 'booked' && <ActionButton path={`appointments/${a.id}/check-in`}>Check in</ActionButton>}
                  {['booked', 'checked_in'].includes(a.status) && new Date(a.startsAt).getTime() + 15 * 60_000 < Date.now() && (
                    <ActionButton path={`appointments/${a.id}/no-show`} variant="secondary">
                      No-show
                    </ActionButton>
                  )}
                  {allowCancel && ['booked', 'checked_in'].includes(a.status) && (
                    <ActionButton path={`appointments/${a.id}/cancel`} variant="danger" reason="Reason">
                      Cancel
                    </ActionButton>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No appointments on this day.</Empty>
        )}
      </QueryState>
    </Card>
  );
}
