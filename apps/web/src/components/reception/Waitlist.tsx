'use client';

import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { ActionButton, Empty, errorMessage, Status } from '@/components/shared';
import { PatientSearch } from '@/components/shared/PatientSearch';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btn, btnSecondary, Table } from '@/components/ui/Table';
import { addDays, formatDate, formatDateTime, today } from '@/lib/format';
import { useAction, useData } from '@/lib/queries';
import type { Patient } from '@/lib/types';

interface Entry {
  id: string;
  patient_name: string;
  mrn: string;
  department_name: string;
  earliest_date: string;
  latest_date: string;
  status: string;
  offered_starts_at: string | null;
  offer_expires_at: string | null;
  offered_provider_name: string | null;
}

export function Waitlist({ patientId }: { patientId?: string }) {
  const list = useData<Entry[]>('waitlist');
  const depts = useData<{ id: string; name: string }[]>('departments');
  const add = useAction('POST');
  const [patient, setPatient] = useState<Patient | null>(null);
  const [dept, setDept] = useState('');
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(addDays(today(), 14));
  const pid = patientId ?? patient?.id;
  return (
    <div className="space-y-6">
      <Card title="Add to the waiting list">
        {!patientId && !patient && (
          <PatientSearch
            action={(p) => (
              <button className={btnSecondary} onClick={() => setPatient(p)}>
                Select
              </button>
            )}
          />
        )}
        {pid && (
          <form
            className="grid gap-3 sm:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate({ path: 'waitlist', body: { patientId: pid, departmentId: dept, earliestDate: from, latestDate: to } });
            }}
          >
            {patient && (
              <p className="text-sm sm:col-span-4">
                Patient:{' '}
                <strong>
                  {patient.givenName} {patient.familyName}
                </strong>{' '}
                ({patient.mrn}){' '}
                <button type="button" className="underline" onClick={() => setPatient(null)}>
                  change
                </button>
              </p>
            )}
            <label className="text-sm">
              Department
              <select required className={inputClassName} value={dept} onChange={(e) => setDept(e.target.value)}>
                <option value="">Choose…</option>
                {depts.data?.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              From
              <input type="date" className={inputClassName} value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="text-sm">
              To
              <input type="date" className={inputClassName} value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
            <div className="self-end">
              <button className={btn} disabled={add.isPending || !dept}>
                Add
              </button>
            </div>
            <div className="sm:col-span-4">
              <FormAlert message={errorMessage(add.error)} />
              {add.isSuccess && (
                <span className="text-sm text-green-700">Added. Freed slots are offered automatically, longest-waiting first.</span>
              )}
            </div>
          </form>
        )}
      </Card>
      <Card title="Waiting list">
        <QueryState isLoading={list.isLoading} error={list.error}>
          {list.data?.length ? (
            <Table caption="Waiting list" head={['Patient', 'Department', 'Dates', 'Status', 'Offer', '']}>
              {list.data.map((w) => (
                <tr key={w.id}>
                  <td className="px-3 py-2">
                    {w.patient_name} <span className="font-mono text-xs text-slate-500">{w.mrn}</span>
                  </td>
                  <td className="px-3 py-2">{w.department_name}</td>
                  <td className="px-3 py-2">
                    {formatDate(w.earliest_date)} – {formatDate(w.latest_date)}
                  </td>
                  <td className="px-3 py-2">
                    <Status value={w.status} />
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {w.status === 'offered' && (
                      <>
                        {formatDateTime(w.offered_starts_at)} with {w.offered_provider_name}
                        <br />
                        hold until {formatDateTime(w.offer_expires_at)}
                      </>
                    )}
                  </td>
                  <td className="space-x-2 px-3 py-2">
                    {w.status === 'offered' && <ActionButton path={`waitlist/${w.id}/accept`}>Accept offer</ActionButton>}
                    {['waiting', 'offered'].includes(w.status) && (
                      <ActionButton path={`waitlist/${w.id}/cancel`} variant="secondary" confirm="Remove from list?">
                        Remove
                      </ActionButton>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty>Nobody is waiting.</Empty>
          )}
        </QueryState>
      </Card>
    </div>
  );
}
