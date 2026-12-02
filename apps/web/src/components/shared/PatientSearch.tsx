'use client';

import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { QueryState } from '@/components/ui/QueryState';
import { Table } from '@/components/ui/Table';
import { formatDate } from '@/lib/format';
import { useData } from '@/lib/queries';
import type { Patient } from '@/lib/types';
import { Empty } from './index';

/** Search box + result table. `action` renders the button(s) for each row. */
export function PatientSearch({ action, initial = '' }: { action: (p: Patient) => React.ReactNode; initial?: string }) {
  const [q, setQ] = useState(initial);
  const [term, setTerm] = useState(initial);
  const result = useData<Patient[]>(`patients?limit=50${term ? `&q=${encodeURIComponent(term)}` : ''}`);
  return (
    <div className="space-y-3">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setTerm(q.trim());
        }}
        className="flex gap-2"
      >
        <label htmlFor="patient-q" className="sr-only">
          Search patients
        </label>
        <input
          id="patient-q"
          className={inputClassName}
          placeholder="MRN, name or phone"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit" className="rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white">
          Search
        </button>
      </form>
      <QueryState isLoading={result.isLoading} error={result.error}>
        {result.data?.length === 0 ? (
          <Empty>No matching patients.</Empty>
        ) : (
          <Table caption="Patients" head={['MRN', 'Name', 'Date of birth', 'Sex', '']}>
            {result.data?.map((p) => (
              <tr key={p.id}>
                <td className="px-3 py-2 font-mono text-xs">{p.mrn}</td>
                <td className="px-3 py-2">
                  {p.givenName} {p.familyName}
                </td>
                <td className="px-3 py-2">{formatDate(p.dateOfBirth)}</td>
                <td className="px-3 py-2 capitalize">{p.sex}</td>
                <td className="px-3 py-2 text-right">{action(p)}</td>
              </tr>
            ))}
          </Table>
        )}
      </QueryState>
    </div>
  );
}
