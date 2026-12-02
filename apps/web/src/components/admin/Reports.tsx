'use client';

import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { Table } from '@/components/ui/Table';
import { addDays, today } from '@/lib/format';
import { useData } from '@/lib/queries';

const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v * 1000) / 10}%`);

/** A labelled horizontal bar (value 0..1) — accessible: the number is always shown as text too. */
function Bar({ value }: { value: number | null }) {
  const w = Math.max(0, Math.min(1, value ?? 0)) * 100;
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-20 rounded bg-slate-100" aria-hidden="true">
        <div className="h-2 rounded bg-indigo-500" style={{ width: `${w}%` }} />
      </div>
      <span className="tabular-nums">{pct(value)}</span>
    </div>
  );
}

interface Util {
  providers: {
    providerId: string;
    providerName: string;
    department: string;
    appointments: number;
    bookedMinutes: number;
    availableMinutes: number;
    utilization: number | null;
    cancellationRate: number | null;
    noShowRate: number | null;
  }[];
  disclaimer: string;
}
interface Wait {
  departments: { department: string; visits: number; medianWaitMinutes: number | null; p90WaitMinutes: number | null }[];
  overall: { visits: number; medianWaitMinutes: number | null; p90WaitMinutes: number | null };
  excludedVisits: number;
}
interface Tat {
  tests: {
    testCode: string;
    testName: string;
    targetHours: number;
    resulted: number;
    medianHours: number | null;
    p90Hours: number | null;
    withinTarget: number | null;
    open: number;
    overdue: number;
  }[];
}
interface Pop {
  patients: number;
  ageSex: Record<string, string | number>[];
  cities: { city: string; patients: number | string }[];
  privacy: string;
}

export function Reports() {
  const [from, setFrom] = useState(addDays(today(), -30));
  const [to, setTo] = useState(today());
  const q = `from=${from}&to=${to}`;
  const util = useData<Util>(`reports/utilization?${q}`);
  const wait = useData<Wait>(`reports/wait-times?${q}`);
  const tat = useData<Tat>(`reports/lab-turnaround?${q}`);
  const pop = useData<Pop>('reports/population');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          From
          <input type="date" className={inputClassName} value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="text-sm">
          To
          <input type="date" className={inputClassName} value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <p className="text-xs text-slate-500">
          Operational statistics on synthetic data, computed by the analytics service. Not for diagnosis or treatment.
        </p>
      </div>
      <Card title="Appointment utilisation">
        <QueryState isLoading={util.isLoading} error={util.error}>
          <Table
            caption="Utilisation by doctor"
            head={['Doctor', 'Department', 'Appointments', 'Booked / scheduled min', 'Utilisation', 'Cancelled', 'No-show']}
          >
            {util.data?.providers.map((p) => (
              <tr key={p.providerId}>
                <td className="px-3 py-2">{p.providerName}</td>
                <td className="px-3 py-2">{p.department}</td>
                <td className="px-3 py-2 tabular-nums">{p.appointments}</td>
                <td className="px-3 py-2 tabular-nums">
                  {p.bookedMinutes} / {p.availableMinutes}
                </td>
                <td className="px-3 py-2">
                  <Bar value={p.utilization} />
                </td>
                <td className="px-3 py-2 tabular-nums">{pct(p.cancellationRate)}</td>
                <td className="px-3 py-2 tabular-nums">{pct(p.noShowRate)}</td>
              </tr>
            ))}
          </Table>
        </QueryState>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Waiting time (check-in → seen)">
          <QueryState isLoading={wait.isLoading} error={wait.error}>
            <p className="mb-2 text-sm">
              Overall median <strong>{wait.data?.overall.medianWaitMinutes ?? '—'} min</strong>, 90th percentile{' '}
              {wait.data?.overall.p90WaitMinutes ?? '—'} min ({wait.data?.overall.visits} visits
              {wait.data?.excludedVisits ? `; ${wait.data.excludedVisits} with missing timings excluded` : ''}).
            </p>
            <Table caption="Waiting time by department" head={['Department', 'Visits', 'Median', 'P90']}>
              {wait.data?.departments.map((d) => (
                <tr key={d.department}>
                  <td className="px-3 py-2">{d.department}</td>
                  <td className="px-3 py-2 tabular-nums">{d.visits}</td>
                  <td className="px-3 py-2 tabular-nums">{d.medianWaitMinutes} min</td>
                  <td className="px-3 py-2 tabular-nums">{d.p90WaitMinutes} min</td>
                </tr>
              ))}
            </Table>
          </QueryState>
        </Card>
        <Card title="Lab turnaround (order → result)">
          <QueryState isLoading={tat.isLoading} error={tat.error}>
            <Table caption="Lab turnaround by test" head={['Test', 'Target', 'Median', 'P90', 'Within target', 'Overdue']}>
              {tat.data?.tests.map((t) => (
                <tr key={t.testCode}>
                  <td className="px-3 py-2">{t.testName}</td>
                  <td className="px-3 py-2 tabular-nums">{t.targetHours} h</td>
                  <td className="px-3 py-2 tabular-nums">{t.medianHours ?? '—'} h</td>
                  <td className="px-3 py-2 tabular-nums">{t.p90Hours ?? '—'} h</td>
                  <td className="px-3 py-2">
                    <Bar value={t.withinTarget} />
                  </td>
                  <td className="px-3 py-2 tabular-nums">{t.overdue}</td>
                </tr>
              ))}
            </Table>
          </QueryState>
        </Card>
      </div>
      <Card title="Synthetic population">
        <QueryState isLoading={pop.isLoading} error={pop.error}>
          <p className="mb-2 text-sm">
            {pop.data?.patients} patients. {pop.data?.privacy}
          </p>
          <div className="grid gap-4 lg:grid-cols-2">
            <Table
              caption="Patients by age band and sex"
              head={['Age band', ...Object.keys(pop.data?.ageSex[0] ?? {}).filter((k) => k !== 'ageBand')]}
            >
              {pop.data?.ageSex.map((r) => (
                <tr key={String(r.ageBand)}>
                  {Object.values(r).map((v, i) => (
                    <td key={i} className="px-3 py-2 tabular-nums">
                      {String(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </Table>
            <Table caption="Patients by city" head={['City', 'Patients']}>
              {pop.data?.cities.map((c) => (
                <tr key={c.city}>
                  <td className="px-3 py-2">{c.city}</td>
                  <td className="px-3 py-2 tabular-nums">{String(c.patients)}</td>
                </tr>
              ))}
            </Table>
          </div>
        </QueryState>
      </Card>
    </div>
  );
}
