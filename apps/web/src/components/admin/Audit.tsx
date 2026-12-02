'use client';

import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { Empty, Status } from '@/components/shared';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { LoadMore, Table } from '@/components/ui/Table';
import { formatDateTime, label } from '@/lib/format';
import { useData, usePaged } from '@/lib/queries';

interface AuditRow {
  id: number;
  created_at: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  request_id: string | null;
}

export function Audit() {
  const [action, setAction] = useState('');
  const [term, setTerm] = useState('');
  const audit = usePaged<AuditRow>(`admin/audit${term ? `?action=${encodeURIComponent(term)}` : ''}`);
  const rows = audit.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <Card title="Audit trail (append-only)">
      <form
        className="mb-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setTerm(action.trim());
        }}
      >
        <label htmlFor="action" className="sr-only">
          Action prefix
        </label>
        <input
          id="action"
          className={`${inputClassName} max-w-xs`}
          placeholder="e.g. record.break_glass, lab., user."
          value={action}
          onChange={(e) => setAction(e.target.value)}
        />
        <button className="rounded-md bg-indigo-600 px-3 py-1.5 text-sm text-white">Filter</button>
      </form>
      <QueryState isLoading={audit.isLoading} error={audit.error}>
        {rows.length ? (
          <Table caption="Audit events" head={['When', 'Action', 'Entity', 'Who', 'Request']}>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap px-3 py-2">{formatDateTime(r.created_at)}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.action}</td>
                <td className="px-3 py-2 text-xs">
                  {r.entity_type} <span className="text-slate-400">{r.entity_id?.slice(0, 8)}</span>
                </td>
                <td className="px-3 py-2">
                  {r.actor_name ?? 'system'} <span className="text-xs text-slate-500">{r.actor_role && label(r.actor_role)}</span>
                </td>
                <td className="px-3 py-2 font-mono text-xs text-slate-500">{r.request_id?.slice(0, 8)}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No events.</Empty>
        )}
        <LoadMore hasNext={Boolean(audit.hasNextPage)} fetching={audit.isFetchingNextPage} onClick={() => audit.fetchNextPage()} />
      </QueryState>
    </Card>
  );
}

interface Security {
  deniedByActor: {
    actor_id: string;
    actor_name: string;
    actor_role: string;
    denied: number;
    distinct_patients: number;
    last_at: string;
    suspicious: boolean;
  }[];
  breakGlass: { id: string; created_at: string; ends_at: string; reason: string; mrn: string; actor_name: string; actor_role: string }[];
}
interface AccessRow {
  id: number;
  created_at: string;
  mrn: string;
  resource: string;
  basis: string;
  outcome: string;
  actor_name: string | null;
  actor_role: string;
}

export function SecurityView() {
  const [hours, setHours] = useState(24);
  const sec = useData<Security>(`admin/security/summary?hours=${hours}`, { refetchInterval: 30_000 });
  const log = usePaged<AccessRow>('admin/access-log?outcome=denied');
  const rows = log.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <div className="space-y-6">
      <label className="text-sm">
        Window{' '}
        <select className={`${inputClassName} inline-block w-40`} value={hours} onChange={(e) => setHours(Number(e.target.value))}>
          <option value={1}>1 hour</option>
          <option value={24}>24 hours</option>
          <option value={168}>7 days</option>
        </select>
      </label>
      <Card title="Refused record access by staff member">
        <QueryState isLoading={sec.isLoading} error={sec.error}>
          {sec.data?.deniedByActor.length ? (
            <Table caption="Denied access" head={['Staff member', 'Role', 'Denied', 'Patients', 'Last', 'Signal']}>
              {sec.data.deniedByActor.map((d) => (
                <tr key={d.actor_id}>
                  <td className="px-3 py-2">{d.actor_name}</td>
                  <td className="px-3 py-2">{label(d.actor_role)}</td>
                  <td className="px-3 py-2 tabular-nums">{d.denied}</td>
                  <td className="px-3 py-2 tabular-nums">{d.distinct_patients}</td>
                  <td className="px-3 py-2">{formatDateTime(d.last_at)}</td>
                  <td className="px-3 py-2">{d.suspicious ? <Status value="denied" /> : '—'}</td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty>No refused access in this window.</Empty>
          )}
        </QueryState>
      </Card>
      <Card title="Break-glass (emergency) access — each must be justified">
        {sec.data?.breakGlass.length ? (
          <Table caption="Break-glass uses" head={['When', 'Who', 'Patient', 'Reason', 'Expires']}>
            {sec.data.breakGlass.map((b) => (
              <tr key={b.id}>
                <td className="px-3 py-2">{formatDateTime(b.created_at)}</td>
                <td className="px-3 py-2">
                  {b.actor_name} <span className="text-xs text-slate-500">{label(b.actor_role)}</span>
                </td>
                <td className="px-3 py-2 font-mono text-xs">{b.mrn}</td>
                <td className="px-3 py-2">{b.reason}</td>
                <td className="px-3 py-2">{formatDateTime(b.ends_at)}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>None.</Empty>
        )}
      </Card>
      <Card title="Latest refused attempts">
        <Table caption="Refused attempts" head={['When', 'Who', 'Patient', 'Resource']}>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="px-3 py-2">{formatDateTime(r.created_at)}</td>
              <td className="px-3 py-2">
                {r.actor_name} <span className="text-xs text-slate-500">{label(r.actor_role ?? '')}</span>
              </td>
              <td className="px-3 py-2 font-mono text-xs">{r.mrn}</td>
              <td className="px-3 py-2 font-mono text-xs">{r.resource}</td>
            </tr>
          ))}
        </Table>
        <LoadMore hasNext={Boolean(log.hasNextPage)} fetching={log.isFetchingNextPage} onClick={() => log.fetchNextPage()} />
      </Card>
    </div>
  );
}
