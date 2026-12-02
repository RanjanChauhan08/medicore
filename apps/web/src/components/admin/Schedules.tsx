'use client';

import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { errorMessage } from '@/components/shared';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btn, Table } from '@/components/ui/Table';
import { useAction, useData } from '@/lib/queries';
import type { Provider } from '@/lib/types';

const DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
interface Rule {
  weekday: number;
  start_time: string;
  end_time: string;
  slot_minutes: number;
  timezone: string;
  department_id: string;
}

function ProviderSchedule({ provider }: { provider: Provider }) {
  const sched = useData<{ rules: Rule[]; blocks: { id: string; starts_at: string; ends_at: string; reason: string }[] }>(
    `providers/${provider.id}/schedule`,
  );
  const save = useAction('PUT');
  const [text, setText] = useState<string | null>(null);
  const current =
    sched.data?.rules.map((r) => `${r.weekday} ${r.start_time.slice(0, 5)}-${r.end_time.slice(0, 5)} ${r.slot_minutes}`).join('\n') ?? '';
  return (
    <QueryState isLoading={sched.isLoading} error={sched.error}>
      <p className="mb-2 text-sm">
        Time zone: <strong>{sched.data?.rules[0]?.timezone ?? provider.timezone}</strong>
      </p>
      <Table caption="Working hours" head={['Day', 'From', 'To', 'Slot']}>
        {sched.data?.rules.map((r, i) => (
          <tr key={i}>
            <td className="px-3 py-1">{DAYS[r.weekday]}</td>
            <td className="px-3 py-1">{r.start_time.slice(0, 5)}</td>
            <td className="px-3 py-1">{r.end_time.slice(0, 5)}</td>
            <td className="px-3 py-1">{r.slot_minutes} min</td>
          </tr>
        ))}
      </Table>
      <form
        className="mt-3 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          const rules = (text ?? current)
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .map((l) => {
              const [d, range, slot] = l.split(/\s+/);
              const [startTime, endTime] = (range ?? '').split('-');
              return { weekday: Number(d), startTime, endTime, slotMinutes: Number(slot) };
            });
          save.mutate({
            path: `providers/${provider.id}/schedule`,
            body: { departmentId: provider.department_id, timezone: sched.data?.rules[0]?.timezone ?? provider.timezone, rules },
          });
        }}
      >
        <label className="block text-sm font-medium" htmlFor={`rules-${provider.id}`}>
          Edit hours — one line per block: <code>weekday(1=Mon) HH:MM-HH:MM slotMinutes</code>
        </label>
        <textarea
          id={`rules-${provider.id}`}
          rows={6}
          className={`${inputClassName} font-mono`}
          value={text ?? current}
          onChange={(e) => setText(e.target.value)}
        />
        <FormAlert message={errorMessage(save.error)} />
        <button className={btn} disabled={save.isPending}>
          Save hours
        </button>
        {save.isSuccess && <span className="ml-2 text-sm text-green-700">Saved.</span>}
      </form>
    </QueryState>
  );
}

export function Schedules() {
  const depts = useData<{ id: string; code: string; name: string; timezone: string; doctors: number }[]>('departments');
  const providers = useData<Provider[]>('providers');
  const [selected, setSelected] = useState('');
  const provider = providers.data?.find((p) => p.id === selected);
  return (
    <div className="space-y-6">
      <Card title="Departments">
        <QueryState isLoading={depts.isLoading} error={depts.error}>
          <Table caption="Departments" head={['Code', 'Name', 'Time zone', 'Doctors']}>
            {depts.data?.map((d) => (
              <tr key={d.id}>
                <td className="px-3 py-2 font-mono text-xs">{d.code}</td>
                <td className="px-3 py-2">{d.name}</td>
                <td className="px-3 py-2">{d.timezone}</td>
                <td className="px-3 py-2">{d.doctors}</td>
              </tr>
            ))}
          </Table>
        </QueryState>
      </Card>
      <Card title="Doctor working hours">
        <label className="text-sm">
          Doctor
          <select className={`${inputClassName} mb-3`} value={selected} onChange={(e) => setSelected(e.target.value)}>
            <option value="">Choose…</option>
            {providers.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.department_name}
              </option>
            ))}
          </select>
        </label>
        {provider && <ProviderSchedule key={provider.id} provider={provider} />}
      </Card>
    </div>
  );
}
