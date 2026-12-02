'use client';

import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { ActionButton, Empty, errorMessage, Notice, Status } from '@/components/shared';
import { SlotPicker } from '@/components/shared/SlotPicker';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btn, Table } from '@/components/ui/Table';
import { useAction, useData } from '@/lib/queries';
import type { Appointment, Slot } from '@/lib/types';
import { useProfile } from './usePatientId';

export function PatientAppointments() {
  const profile = useProfile();
  const list = useData<Appointment[]>('appointments?order=desc&limit=50');
  const book = useAction('POST', { idempotent: true });
  const [pick, setPick] = useState<{ providerId: string; slot: Slot; tz: string } | null>(null);
  const [reason, setReason] = useState('');
  const [booked, setBooked] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <Card title="Book an appointment">
        <SlotPicker selected={pick?.slot.startsAt} onPick={(providerId, slot, tz) => setPick({ providerId, slot, tz })} />
        {pick && (
          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              book.mutate(
                {
                  path: 'appointments',
                  body: {
                    patientId: profile.data!.patient_id,
                    providerId: pick.providerId,
                    startsAt: pick.slot.startsAt,
                    reason: reason || undefined,
                  },
                },
                {
                  onSuccess: (r) => {
                    setBooked((r.data as Appointment).localTime);
                    setPick(null);
                    setReason('');
                  },
                },
              );
            }}
          >
            <p className="text-sm">
              Selected: <strong>{pick.slot.localStart}</strong> ({pick.tz})
            </p>
            <label htmlFor="appt-reason" className="block text-sm font-medium">
              Reason for visit (optional)
            </label>
            <input id="appt-reason" maxLength={200} className={inputClassName} value={reason} onChange={(e) => setReason(e.target.value)} />
            <FormAlert message={errorMessage(book.error)} />
            <button type="submit" className={btn} disabled={book.isPending}>
              {book.isPending ? 'Booking…' : 'Confirm booking'}
            </button>
          </form>
        )}
        {booked && (
          <div className="mt-3">
            <Notice tone="success">Booked for {booked}. A confirmation message has been sent.</Notice>
          </div>
        )}
      </Card>
      <Card title="My appointments">
        <QueryState isLoading={list.isLoading} error={list.error}>
          {list.data?.length ? (
            <Table caption="My appointments" head={['When', 'Doctor', 'Status', '']}>
              {list.data.map((a) => (
                <tr key={a.id}>
                  <td className="px-3 py-2">{a.localTime}</td>
                  <td className="px-3 py-2">
                    {a.providerName}
                    <div className="text-xs text-slate-500">{a.departmentName}</div>
                  </td>
                  <td className="px-3 py-2">
                    <Status value={a.status} />
                  </td>
                  <td className="px-3 py-2 text-right">
                    {a.status === 'booked' && (
                      <ActionButton path={`appointments/${a.id}/cancel`} variant="danger" reason="Reason for cancelling">
                        Cancel
                      </ActionButton>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty>You have no appointments yet.</Empty>
          )}
        </QueryState>
        <p className="mt-2 text-xs text-slate-500">
          Online cancellation closes 2 hours before the appointment. After that, please call reception.
        </p>
      </Card>
    </div>
  );
}
