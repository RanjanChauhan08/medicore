'use client';

import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { LoadMore, Table } from '@/components/ui/Table';
import { ActionButton, Status } from '@/components/shared';
import { formatDateTime, label } from '@/lib/format';
import { useData, usePaged } from '@/lib/queries';
import { useProfile } from './usePatientId';

const EXPLAIN: Record<string, string> = {
  treatment: 'Allows clinicians to examine, prescribe and order tests for you.',
  data_sharing: 'Allows your record to be shared with other healthcare systems (FHIR exchange).',
  communications: 'Allows appointment confirmations, reminders and result alerts by email/SMS.',
  research: 'Allows de-identified use of your data for research.',
};

export interface ConsentView {
  current: { type: string; status: string; method: string | null; updated_at: string | null }[];
  history: { type: string; status: string; method: string; created_at: string; changed_by_name: string; changed_by_role: string }[];
}

export function ConsentList({ patientId, staff = false }: { patientId: string; staff?: boolean }) {
  const consents = useData<ConsentView>(`patients/${patientId}/consents`);
  return (
    <QueryState isLoading={consents.isLoading} error={consents.error}>
      <ul className="divide-y divide-slate-100">
        {consents.data?.current.map((c) => (
          <li key={c.type} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="font-medium">
                {label(c.type)} <Status value={c.status} />
              </p>
              <p className="text-sm text-slate-600">{EXPLAIN[c.type]}</p>
            </div>
            <ActionButton
              path={`patients/${patientId}/consents/${c.type}`}
              method="PUT"
              variant={c.status === 'granted' ? 'danger' : 'primary'}
              body={{ status: c.status === 'granted' ? 'revoked' : 'granted', ...(staff ? { method: 'in_person' } : {}) }}
              confirm={c.status === 'granted' ? 'Withdraw this consent?' : undefined}
            >
              {c.status === 'granted' ? 'Withdraw' : 'Give consent'}
            </ActionButton>
          </li>
        ))}
      </ul>
      {consents.data && consents.data.history.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer">History</summary>
          <ul className="mt-2 space-y-1">
            {consents.data.history.map((h, i) => (
              <li key={i}>
                {formatDateTime(h.created_at)} — {label(h.type)} {h.status} ({h.method}) by {h.changed_by_name ?? 'system'}
              </li>
            ))}
          </ul>
        </details>
      )}
    </QueryState>
  );
}

interface AccessEntry {
  id: number;
  created_at: string;
  actor_name: string | null;
  actor_role: string;
  resource: string;
  basis: string;
  outcome: string;
}

export function AccessLog({ patientId }: { patientId: string }) {
  const log = usePaged<AccessEntry>(`patients/${patientId}/access-log`);
  const rows = log.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <QueryState isLoading={log.isLoading} error={log.error}>
      <Table caption="Who accessed the record" head={['When', 'Who', 'What', 'Basis', 'Outcome']}>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className="px-3 py-2">{formatDateTime(r.created_at)}</td>
            <td className="px-3 py-2">
              {r.actor_name ?? '—'} <span className="text-xs text-slate-500">({label(r.actor_role ?? '')})</span>
            </td>
            <td className="px-3 py-2 font-mono text-xs">{r.resource}</td>
            <td className="px-3 py-2">{label(r.basis)}</td>
            <td className="px-3 py-2">
              <Status value={r.outcome} />
            </td>
          </tr>
        ))}
      </Table>
      <LoadMore hasNext={Boolean(log.hasNextPage)} fetching={log.isFetchingNextPage} onClick={() => log.fetchNextPage()} />
    </QueryState>
  );
}

export function PatientConsents() {
  const profile = useProfile();
  const id = profile.data?.patient_id;
  return (
    <div className="space-y-6">
      <Card title="My consents">{id && <ConsentList patientId={id} />}</Card>
      <Card title="Who has looked at my record">
        <p className="mb-3 text-sm text-slate-600">
          Every time someone opens your record it is logged, including refused attempts and emergency access.
        </p>
        {id && <AccessLog patientId={id} />}
      </Card>
    </div>
  );
}
