'use client';

import { ExchangeTable, type Exchange } from '@/components/reception/FhirImport';
import { ActionButton, Empty, Status } from '@/components/shared';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { Table } from '@/components/ui/Table';
import { formatDateTime } from '@/lib/format';
import { useData } from '@/lib/queries';

interface Failed {
  id: string;
  queue: string;
  job_name: string;
  error: string;
  attempts: number;
  failed_at: string;
  retried_at: string | null;
}
interface Notif {
  delayThresholdSeconds: number;
  summary: { status: string; channel: string; n: number }[];
  delayed: { id: string; channel: string; template: string; attempts: number; last_error: string | null; age_seconds: number }[];
  outboxBacklog: number;
}

export function Operations() {
  const failed = useData<Failed[]>('admin/jobs/failed', { refetchInterval: 15_000 });
  const notif = useData<Notif>('admin/notifications', { refetchInterval: 15_000 });
  const fhir = useData<{ server: string; exchanges: Exchange[] }>('fhir/exchanges', { refetchInterval: 15_000 });
  return (
    <div className="space-y-6">
      <Card title="Notification delivery (sandbox email/SMS)">
        <QueryState isLoading={notif.isLoading} error={notif.error}>
          <p className="mb-2 text-sm">
            Outbox backlog: <strong>{notif.data?.outboxBacklog}</strong>. Messages queued longer than {notif.data?.delayThresholdSeconds}s
            are listed as delayed.
          </p>
          <div className="mb-3 flex flex-wrap gap-3 text-sm">
            {notif.data?.summary.map((s) => (
              <span key={`${s.status}-${s.channel}`}>
                {s.channel} <Status value={s.status} /> {s.n}
              </span>
            ))}
          </div>
          {notif.data?.delayed.length ? (
            <Table caption="Delayed notifications" head={['Template', 'Channel', 'Age', 'Attempts', 'Last error']}>
              {notif.data.delayed.map((n) => (
                <tr key={n.id}>
                  <td className="px-3 py-2 font-mono text-xs">{n.template}</td>
                  <td className="px-3 py-2">{n.channel}</td>
                  <td className="px-3 py-2">{Math.round(n.age_seconds / 60)} min</td>
                  <td className="px-3 py-2">{n.attempts}</td>
                  <td className="px-3 py-2 text-xs">{n.last_error ?? '—'}</td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty>No delayed notifications.</Empty>
          )}
        </QueryState>
      </Card>
      <Card title="Failed background jobs">
        <QueryState isLoading={failed.isLoading} error={failed.error}>
          {failed.data?.length ? (
            <Table caption="Failed jobs" head={['Failed', 'Queue', 'Job', 'Error', 'Attempts', '']}>
              {failed.data.map((j) => (
                <tr key={j.id}>
                  <td className="px-3 py-2">{formatDateTime(j.failed_at)}</td>
                  <td className="px-3 py-2">{j.queue}</td>
                  <td className="px-3 py-2 font-mono text-xs">{j.job_name}</td>
                  <td className="px-3 py-2 text-xs">{j.error}</td>
                  <td className="px-3 py-2">{j.attempts}</td>
                  <td className="px-3 py-2">
                    {j.retried_at ? (
                      <span className="text-xs">retried {formatDateTime(j.retried_at)}</span>
                    ) : (
                      <ActionButton path={`admin/jobs/failed/${j.id}/retry`}>Retry</ActionButton>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty>No failed jobs.</Empty>
          )}
        </QueryState>
      </Card>
      <Card title="FHIR exchanges">
        <p className="mb-2 text-sm">
          Server: <code>{fhir.data?.server}</code>
        </p>
        <QueryState isLoading={fhir.isLoading} error={fhir.error}>
          <ExchangeTable rows={fhir.data?.exchanges ?? []} />
        </QueryState>
      </Card>
    </div>
  );
}
