'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { Empty, Status } from '@/components/shared';
import { formatDateTime } from '@/lib/format';
import { useData } from '@/lib/queries';
import type { Appointment } from '@/lib/types';
import { useProfile } from './usePatientId';

export function PatientOverview() {
  const profile = useProfile();
  // Fixed once per visit: a new timestamp on every render would start a new query each time.
  const [from] = useState(() => new Date(Date.now() - 3_600_000).toISOString());
  const appts = useData<Appointment[]>(`appointments?status=booked,checked_in&from=${encodeURIComponent(from)}&limit=5`);
  const summary = useData<{
    labResults: { id: string; test_name: string; value: string; unit: string; flag: string; resulted_at: string }[];
  }>(profile.data?.patient_id ? `patients/${profile.data.patient_id}/summary` : null);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Upcoming appointments">
        <QueryState isLoading={appts.isLoading} error={appts.error}>
          {appts.data?.length ? (
            <ul className="divide-y divide-slate-100">
              {appts.data.map((a) => (
                <li key={a.id} className="flex items-center justify-between py-2 text-sm">
                  <span>
                    <span className="font-medium">{a.localTime}</span>
                    <br />
                    <span className="text-slate-600">
                      {a.providerName} · {a.departmentName}
                    </span>
                  </span>
                  <Status value={a.status} />
                </li>
              ))}
            </ul>
          ) : (
            <Empty>No upcoming appointments.</Empty>
          )}
        </QueryState>
        <Link href="/patient/appointments" className="mt-3 inline-block text-sm text-indigo-700 underline">
          Book or manage appointments
        </Link>
      </Card>
      <Card title="Recent test results">
        <QueryState isLoading={summary.isLoading} error={summary.error}>
          {summary.data?.labResults.length ? (
            <ul className="divide-y divide-slate-100">
              {summary.data.labResults.slice(0, 5).map((r) => (
                <li key={r.id} className="flex items-center justify-between py-2 text-sm">
                  <span>
                    {r.test_name}: <strong>{Number(r.value)}</strong> {r.unit}
                    <br />
                    <span className="text-xs text-slate-500">{formatDateTime(r.resulted_at)}</span>
                  </span>
                  <Status value={r.flag} />
                </li>
              ))}
            </ul>
          ) : (
            <Empty>No verified results yet.</Empty>
          )}
        </QueryState>
        <p className="mt-3 text-xs text-slate-500">
          Results appear here once your doctor has reviewed them. Talk to your doctor about what they mean.
        </p>
      </Card>
    </div>
  );
}
