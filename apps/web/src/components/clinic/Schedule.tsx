'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { useSession } from '@/components/providers/SessionContext';
import { ActionButton, Empty, Status } from '@/components/shared';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { Table } from '@/components/ui/Table';
import { can } from '@/lib/auth/roles';
import { formatDateTime, today } from '@/lib/format';
import { useData } from '@/lib/queries';
import type { Appointment } from '@/lib/types';

export function Schedule() {
  const { role } = useSession();
  const router = useRouter();
  const [day, setDay] = useState(today());
  const from = new Date(`${day}T00:00:00`).toISOString();
  const to = new Date(new Date(`${day}T00:00:00`).getTime() + 86_400_000).toISOString();
  const list = useData<Appointment[]>(`appointments?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&limit=100`, {
    refetchInterval: 30_000,
  });
  return (
    <Card title={role === 'doctor' ? 'My appointments' : 'Department appointments'}>
      <label htmlFor="sched-day" className="text-sm font-medium">
        Day
      </label>
      <input
        id="sched-day"
        type="date"
        value={day}
        onChange={(e) => setDay(e.target.value)}
        className={`${inputClassName} mb-3 max-w-xs`}
      />
      <QueryState isLoading={list.isLoading} error={list.error}>
        {list.data?.length ? (
          <Table caption="Appointments" head={['Time', 'Patient', 'Reason', 'Status', '']}>
            {list.data.map((a) => (
              <tr key={a.id}>
                <td className="whitespace-nowrap px-3 py-2">{formatDateTime(a.startsAt, a.timezone)}</td>
                <td className="px-3 py-2">
                  <Link href={`/clinic/patients/${a.patientId}`} className="text-indigo-700 underline">
                    {a.patientName}
                  </Link>
                  <div className="font-mono text-xs text-slate-500">{a.mrn}</div>
                </td>
                <td className="px-3 py-2">{a.reason ?? '—'}</td>
                <td className="px-3 py-2">
                  <Status value={a.status} />
                </td>
                <td className="space-x-2 px-3 py-2">
                  {a.status === 'booked' && can(role, 'appointments:checkin') && (
                    <ActionButton path={`appointments/${a.id}/check-in`}>Check in</ActionButton>
                  )}
                  {a.status === 'checked_in' && can(role, 'encounters:manage') && (
                    <ActionButton
                      path={`appointments/${a.id}/encounter`}
                      onDone={(e) => router.push(`/clinic/encounters/${(e as { id: string }).id}`)}
                    >
                      Start visit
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
