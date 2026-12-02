'use client';

import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { QueryState } from '@/components/ui/QueryState';
import { addDays, today } from '@/lib/format';
import { useData } from '@/lib/queries';
import type { Provider, Slot } from '@/lib/types';
import { Empty } from './index';

/** Choose a doctor, a date and a free slot. Times are shown in the doctor's time zone. */
export function SlotPicker({
  onPick,
  selected,
}: {
  onPick: (providerId: string, slot: Slot, timezone: string) => void;
  selected?: string;
}) {
  const providers = useData<Provider[]>('providers');
  const [providerId, setProviderId] = useState('');
  const [date, setDate] = useState(addDays(today(), 1));
  const availability = useData<{ timezone: string; slots: Slot[] }>(
    providerId ? `providers/${providerId}/availability?date=${date}` : null,
  );
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="slot-provider" className="block text-sm font-medium">
            Doctor
          </label>
          <select id="slot-provider" className={inputClassName} value={providerId} onChange={(e) => setProviderId(e.target.value)}>
            <option value="">Choose a doctor…</option>
            {providers.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.department_name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="slot-date" className="block text-sm font-medium">
            Date
          </label>
          <input
            id="slot-date"
            type="date"
            className={inputClassName}
            min={today()}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </div>
      </div>
      {providerId && (
        <QueryState isLoading={availability.isLoading} error={availability.error}>
          {availability.data && availability.data.slots.length === 0 ? (
            <Empty>No free times on this day. Try another date, or join the waiting list.</Empty>
          ) : (
            <fieldset>
              <legend className="mb-2 text-sm text-slate-600">Free times ({availability.data?.timezone})</legend>
              <div className="flex flex-wrap gap-2">
                {availability.data?.slots.map((s) => (
                  <button
                    key={s.startsAt}
                    type="button"
                    aria-pressed={selected === s.startsAt}
                    onClick={() => onPick(providerId, s, availability.data!.timezone)}
                    className={`rounded-md border px-3 py-1.5 text-sm ${selected === s.startsAt ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 bg-white hover:bg-slate-100'}`}
                  >
                    {s.localStart}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
        </QueryState>
      )}
    </div>
  );
}
