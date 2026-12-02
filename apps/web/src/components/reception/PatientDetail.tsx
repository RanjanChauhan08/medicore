'use client';

import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { ConsentList } from '@/components/patient/PatientConsents';
import { ActionButton, Empty, errorMessage, KeyValue, Notice, Status } from '@/components/shared';
import { SlotPicker } from '@/components/shared/SlotPicker';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btn, Table } from '@/components/ui/Table';
import { formatDate } from '@/lib/format';
import { useAction, useData } from '@/lib/queries';
import type { Appointment, Patient, Slot } from '@/lib/types';

export function BookFor({ patientId }: { patientId: string }) {
  const book = useAction('POST', { idempotent: true });
  const [pick, setPick] = useState<{ providerId: string; slot: Slot } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      <SlotPicker selected={pick?.slot.startsAt} onPick={(providerId, slot) => setPick({ providerId, slot })} />
      {pick && (
        <button
          type="button"
          className={btn}
          disabled={book.isPending}
          onClick={() =>
            book.mutate(
              { path: 'appointments', body: { patientId, providerId: pick.providerId, startsAt: pick.slot.startsAt } },
              { onSuccess: (r) => (setDone((r.data as Appointment).localTime), setPick(null)) },
            )
          }
        >
          {book.isPending ? 'Booking…' : `Book ${pick.slot.localStart}`}
        </button>
      )}
      <FormAlert message={errorMessage(book.error)} />
      {done && <Notice tone="success">Booked for {done}.</Notice>}
    </div>
  );
}

function EditContact({ patient }: { patient: Patient }) {
  const save = useAction('PATCH');
  const [phone, setPhone] = useState(patient.phone ?? '');
  const [city, setCity] = useState(patient.city ?? '');
  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({
          path: `patients/${patient.id}`,
          body: { phone: phone || undefined, city: city || undefined },
          ifMatch: patient.version,
        });
      }}
    >
      <label className="text-sm">
        Mobile
        <input className={inputClassName} value={phone} onChange={(e) => setPhone(e.target.value)} />
      </label>
      <label className="text-sm">
        City
        <input className={inputClassName} value={city} onChange={(e) => setCity(e.target.value)} />
      </label>
      <button type="submit" className={btn} disabled={save.isPending}>
        Save
      </button>
      <span className="w-full">
        <FormAlert message={errorMessage(save.error)} />
        {save.isSuccess && <span className="text-xs text-green-700">Saved.</span>}
      </span>
    </form>
  );
}

export function ReceptionPatientDetail({ id }: { id: string }) {
  const patient = useData<Patient>(`patients/${id}`);
  const appts = useData<Appointment[]>(`appointments?patientId=${id}&order=desc&limit=20`);
  return (
    <QueryState isLoading={patient.isLoading} error={patient.error}>
      {patient.data && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Demographics">
            <KeyValue
              items={[
                [
                  'MRN',
                  <span key="m" className="font-mono">
                    {patient.data.mrn}
                  </span>,
                ],
                ['Name', `${patient.data.givenName} ${patient.data.familyName}`],
                ['Date of birth', formatDate(patient.data.dateOfBirth)],
                ['Sex', patient.data.sex],
                ['Mobile', patient.data.phone],
                ['Email', patient.data.email],
                ['City', patient.data.city],
                ['Portal account', patient.data.hasPortalAccount ? 'Yes' : 'No'],
              ]}
            />
            <EditContact patient={patient.data} />
          </Card>
          <Card title="Consents">
            <ConsentList patientId={id} staff />
          </Card>
          <Card title="Book an appointment">
            <BookFor patientId={id} />
          </Card>
          <Card title="Appointments">
            <QueryState isLoading={appts.isLoading} error={appts.error}>
              {appts.data?.length ? (
                <Table caption="Appointments" head={['When', 'Doctor', 'Status', '']}>
                  {appts.data.map((a) => (
                    <tr key={a.id}>
                      <td className="px-3 py-2">{a.localTime}</td>
                      <td className="px-3 py-2">{a.providerName}</td>
                      <td className="px-3 py-2">
                        <Status value={a.status} />
                      </td>
                      <td className="px-3 py-2">
                        {a.status === 'booked' && (
                          <ActionButton path={`appointments/${a.id}/cancel`} variant="danger" reason="Reason">
                            Cancel
                          </ActionButton>
                        )}
                      </td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <Empty>No appointments.</Empty>
              )}
            </QueryState>
          </Card>
          <p className="text-xs text-slate-500 lg:col-span-2">
            Reception sees demographics, consents and appointments only. Clinical details are restricted to the care team.
          </p>
        </div>
      )}
    </QueryState>
  );
}
