'use client';

import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { Empty, Status } from '@/components/shared';
import { formatDateTime } from '@/lib/format';
import { useData } from '@/lib/queries';

interface Message {
  id: string;
  channel: string;
  subject: string;
  body: string;
  status: string;
  created_at: string;
}

/** The sandbox outbox: what MediCore "sent" by email or SMS. Nothing really leaves the system. */
export function Messages() {
  const msgs = useData<Message[]>('me/notifications?limit=50');
  return (
    <Card title="Messages (sandbox email & SMS)">
      <QueryState isLoading={msgs.isLoading} error={msgs.error}>
        {msgs.data?.length ? (
          <ul className="divide-y divide-slate-100">
            {msgs.data.map((m) => (
              <li key={m.id} className="py-3 text-sm">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {m.subject} <span className="text-xs uppercase text-slate-500">{m.channel}</span> <Status value={m.status} />
                </p>
                <p className="text-slate-700">{m.body}</p>
                <p className="text-xs text-slate-500">{formatDateTime(m.created_at)}</p>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No messages.</Empty>
        )}
      </QueryState>
    </Card>
  );
}
