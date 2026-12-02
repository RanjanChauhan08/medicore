'use client';

import { useState, type ReactNode } from 'react';
import { Badge } from '@/components/ui/Badge';
import { FormAlert } from '@/components/forms/FormAlert';
import { inputClassName } from '@/components/forms/Field';
import { btn, btnDanger, btnSecondary } from '@/components/ui/Table';
import { ApiError } from '@/lib/bff';
import { label, STATUS_TONE } from '@/lib/format';
import { useAction } from '@/lib/queries';

export function Status({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="text-slate-400">—</span>;
  return <Badge tone={STATUS_TONE[value] ?? 'gray'}>{label(value)}</Badge>;
}

export const errorMessage = (e: unknown) => (e instanceof ApiError ? e.message : e ? 'Something went wrong. Please try again.' : null);

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'success' | 'warning'; children: ReactNode }) {
  const cls = {
    info: 'border-blue-200 bg-blue-50 text-blue-800',
    success: 'border-green-200 bg-green-50 text-green-800',
    warning: 'border-amber-200 bg-amber-50 text-amber-900',
  }[tone];
  return (
    <div role="status" className={`rounded-md border px-3 py-2 text-sm ${cls}`}>
      {children}
    </div>
  );
}

/**
 * One button that calls the API. Optional `reason`/`confirm` turn it into a two-step control (no
 * browser dialogs). Errors from the API are shown next to the button; success shows a short notice.
 */
export function ActionButton({
  path,
  body,
  method = 'POST',
  children,
  variant = 'primary',
  confirm,
  reason,
  idempotent,
  done,
  onDone,
}: {
  path: string;
  body?: unknown;
  method?: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  children: ReactNode;
  variant?: 'primary' | 'secondary' | 'danger';
  confirm?: string;
  reason?: string;
  idempotent?: boolean;
  done?: string;
  onDone?: (data: unknown) => void;
}) {
  const action = useAction(method, { idempotent });
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState('');
  const [ok, setOk] = useState(false);
  const cls = variant === 'primary' ? btn : variant === 'danger' ? btnDanger : btnSecondary;
  const run = () =>
    action.mutate(
      { path, body: reason ? { ...(body as object), reason: text } : body },
      {
        onSuccess: (r) => {
          setAsking(false);
          setOk(true);
          onDone?.(r.data);
        },
      },
    );
  if (asking)
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        {reason && (
          <input
            aria-label={reason}
            placeholder={reason}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={`${inputClassName} w-56`}
          />
        )}
        {confirm && <span className="text-sm">{confirm}</span>}
        <button type="button" className={cls} disabled={action.isPending || (Boolean(reason) && text.trim().length < 3)} onClick={run}>
          {action.isPending ? 'Working…' : 'Confirm'}
        </button>
        <button type="button" className={btnSecondary} onClick={() => setAsking(false)}>
          Cancel
        </button>
        {action.error && (
          <span className="w-full">
            <FormAlert message={errorMessage(action.error)} />
          </span>
        )}
      </span>
    );
  return (
    <span className="inline-flex flex-col gap-1">
      <button type="button" className={cls} disabled={action.isPending} onClick={() => (confirm || reason ? setAsking(true) : run())}>
        {action.isPending ? 'Working…' : children}
      </button>
      {action.error && <FormAlert message={errorMessage(action.error)} />}
      {ok && done && <span className="text-xs text-green-700">{done}</span>}
    </span>
  );
}

export function KeyValue({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3 border-b border-slate-100 py-1">
          <dt className="text-slate-500">{k}</dt>
          <dd className="text-right font-medium">{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{children}</p>;
}
