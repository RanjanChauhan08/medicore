'use client';

import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { Empty, errorMessage, Status } from '@/components/shared';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btn, Table } from '@/components/ui/Table';
import { formatDateTime } from '@/lib/format';
import { useAction, useData } from '@/lib/queries';

export interface Exchange {
  id: string;
  direction: string;
  status: string;
  summary: Record<string, unknown>;
  error: string | null;
  remote_ref: string | null;
  mrn: string | null;
  created_at: string;
  requested_by_name: string | null;
}

export function ExchangeTable({ rows }: { rows: Exchange[] }) {
  if (!rows.length) return <Empty>No exchanges yet.</Empty>;
  return (
    <Table caption="FHIR exchanges" head={['When', 'Direction', 'Patient', 'Status', 'Result', 'By']}>
      {rows.map((x) => (
        <tr key={x.id}>
          <td className="px-3 py-2">{formatDateTime(x.created_at)}</td>
          <td className="px-3 py-2 capitalize">{x.direction}</td>
          <td className="px-3 py-2 font-mono text-xs">{x.mrn ?? x.remote_ref}</td>
          <td className="px-3 py-2">
            <Status value={x.status} />
          </td>
          <td className="px-3 py-2 text-xs">
            {x.error ??
              Object.entries(x.summary)
                .filter(([k]) => k !== 'force')
                .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join('; ') : v}`)
                .join(', ')}
          </td>
          <td className="px-3 py-2">{x.requested_by_name}</td>
        </tr>
      ))}
    </Table>
  );
}

export function FhirImport() {
  const [remoteId, setRemoteId] = useState('syn-pat-1');
  const run = useAction('POST');
  const list = useData<{ server: string; exchanges: Exchange[] }>('fhir/exchanges', { refetchInterval: 3_000 });
  return (
    <div className="space-y-6">
      <Card title="Import a patient from the FHIR server">
        <p className="mb-3 text-sm text-slate-600">
          Server: <code>{list.data?.server}</code> (synthetic sandbox). The import is validated and idempotent: the same remote patient
          always maps to the same MRN.
        </p>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run.mutate({ path: 'fhir/imports', body: { remotePatientId: remoteId.trim() } });
          }}
        >
          <label htmlFor="remote" className="sr-only">
            Remote Patient id
          </label>
          <input id="remote" className={`${inputClassName} max-w-xs`} value={remoteId} onChange={(e) => setRemoteId(e.target.value)} />
          <button className={btn} disabled={run.isPending}>
            Import
          </button>
        </form>
        <FormAlert message={errorMessage(run.error)} />
      </Card>
      <Card title="Recent exchanges">
        <QueryState isLoading={list.isLoading} error={list.error}>
          <ExchangeTable rows={list.data?.exchanges ?? []} />
        </QueryState>
      </Card>
    </div>
  );
}
