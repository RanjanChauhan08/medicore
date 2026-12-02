'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Field, inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { SubmitButton } from '@/components/forms/SubmitButton';
import { useSession } from '@/components/providers/SessionContext';
import { ActionButton, Empty, errorMessage, Status } from '@/components/shared';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btn, Table } from '@/components/ui/Table';
import { can } from '@/lib/auth/roles';
import { applyServerErrors } from '@/lib/form-errors';
import { formatDateTime } from '@/lib/format';
import { useAction, useData } from '@/lib/queries';
import { prescriptionSchema } from '@/lib/validation/schemas';

interface EncounterData {
  id: string;
  patientId: string;
  status: string;
  startedAt: string;
  providerName: string;
  chiefComplaint: string | null;
  clinicalNotes: string | null;
  vitals: Record<string, number>;
  version: number;
  diagnoses: { id: string; code: string; description: string; kind: string }[];
  prescriptions: {
    id: string;
    medication_name: string;
    dose: string;
    unit: string;
    route: string;
    frequency_per_day: number;
    duration_days: number;
    status: string;
  }[];
  labOrders: { id: string; test_name: string; priority: string; status: string; accession_number: string }[];
}

const VITALS = [
  ['systolic', 'Systolic (mmHg)'],
  ['diastolic', 'Diastolic (mmHg)'],
  ['heartRate', 'Heart rate (/min)'],
  ['respiratoryRate', 'Resp. rate (/min)'],
  ['temperatureC', 'Temperature (°C)'],
  ['spo2', 'SpO₂ (%)'],
  ['weightKg', 'Weight (kg)'],
  ['heightCm', 'Height (cm)'],
] as const;

function Notes({ e }: { e: EncounterData }) {
  const { role } = useSession();
  const save = useAction('PATCH');
  const [notes, setNotes] = useState(e.clinicalNotes ?? '');
  const [complaint, setComplaint] = useState(e.chiefComplaint ?? '');
  const [vitals, setVitals] = useState<Record<string, string>>(
    Object.fromEntries(VITALS.map(([k]) => [k, e.vitals?.[k]?.toString() ?? ''])),
  );
  const active = e.status === 'in_progress';
  return (
    <form
      className="space-y-3"
      onSubmit={(ev) => {
        ev.preventDefault();
        const v = Object.fromEntries(
          Object.entries(vitals)
            .filter(([, x]) => x !== '')
            .map(([k, x]) => [k, Number(x)]),
        );
        const body =
          role === 'doctor' ? { chiefComplaint: complaint || undefined, clinicalNotes: notes || undefined, vitals: v } : { vitals: v };
        save.mutate({ path: `encounters/${e.id}`, body, ifMatch: e.version });
      }}
    >
      {role === 'doctor' && (
        <>
          <label className="block text-sm font-medium" htmlFor="complaint">
            Chief complaint
          </label>
          <input
            id="complaint"
            className={inputClassName}
            disabled={!active}
            value={complaint}
            onChange={(x) => setComplaint(x.target.value)}
          />
          <label className="block text-sm font-medium" htmlFor="notes">
            Clinical notes
          </label>
          <textarea
            id="notes"
            rows={5}
            className={inputClassName}
            disabled={!active}
            value={notes}
            onChange={(x) => setNotes(x.target.value)}
          />
        </>
      )}
      <fieldset className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <legend className="mb-1 text-sm font-medium">Vitals</legend>
        {VITALS.map(([k, l]) => (
          <label key={k} className="text-xs">
            {l}
            <input
              inputMode="decimal"
              className={inputClassName}
              disabled={!active}
              value={vitals[k]}
              onChange={(x) => setVitals({ ...vitals, [k]: x.target.value })}
            />
          </label>
        ))}
      </fieldset>
      <FormAlert message={errorMessage(save.error)} />
      {save.error && 'fields' in (save.error as object) && (
        <ul className="text-xs text-red-700">
          {Object.entries((save.error as { fields?: Record<string, string[]> }).fields ?? {}).map(([k, m]) => (
            <li key={k}>
              {k}: {m?.[0]}
            </li>
          ))}
        </ul>
      )}
      {active && (
        <button className={btn} disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save'}
        </button>
      )}
      {save.isSuccess && <span className="ml-2 text-sm text-green-700">Saved.</span>}
    </form>
  );
}

function Diagnosis({ id }: { id: string }) {
  const add = useAction('POST');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState('confirmed');
  return (
    <form
      className="grid gap-2 sm:grid-cols-4"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate(
          { path: `encounters/${id}/diagnoses`, body: { code, description, kind } },
          { onSuccess: () => (setCode(''), setDescription('')) },
        );
      }}
    >
      <label className="text-sm">
        ICD-10 code
        <input className={inputClassName} placeholder="J06.9" value={code} onChange={(e) => setCode(e.target.value)} />
      </label>
      <label className="text-sm sm:col-span-2">
        Description
        <input className={inputClassName} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <label className="text-sm">
        Kind
        <select className={inputClassName} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="confirmed">Confirmed</option>
          <option value="provisional">Provisional</option>
          <option value="ruled_out">Ruled out</option>
        </select>
      </label>
      <div className="sm:col-span-4">
        <button className={btn} disabled={add.isPending}>
          Add diagnosis
        </button>
        <FormAlert message={errorMessage(add.error)} />
      </div>
    </form>
  );
}

type RxValues = z.infer<typeof prescriptionSchema>;

export function PrescriptionForm({ encounterId }: { encounterId: string }) {
  const meds = useData<
    {
      code: string;
      name: string;
      unit: string;
      routes: string[];
      min_single_dose: string;
      max_single_dose: string;
      max_daily_dose: string;
    }[]
  >('medications');
  const add = useAction('POST');
  const [error, setError] = useState<string | null>(null);
  const form = useForm<RxValues>({
    resolver: zodResolver(prescriptionSchema) as never,
    defaultValues: {
      medicationCode: '',
      dose: '' as never,
      unit: 'mg',
      route: 'oral',
      frequencyPerDay: 1,
      durationDays: 5,
      instructions: '',
    },
  });
  const selected = meds.data?.find((m) => m.code === form.watch('medicationCode'));
  const e = form.formState.errors;
  return (
    <form
      noValidate
      className="grid gap-3 sm:grid-cols-3"
      onSubmit={form.handleSubmit(async (v) => {
        setError(null);
        try {
          await add.mutateAsync({
            path: `encounters/${encounterId}/prescriptions`,
            body: { ...v, instructions: v.instructions || undefined },
          });
          form.reset();
        } catch (err) {
          setError(applyServerErrors(err, v, form.setError));
        }
      })}
    >
      <Field id="rx-med" label="Medicine" required error={e.medicationCode?.message}>
        {(p) => (
          <select
            {...p}
            className={inputClassName}
            {...form.register('medicationCode', {
              onChange: (ev) => {
                const m = meds.data?.find((x) => x.code === ev.target.value);
                if (m) {
                  form.setValue('unit', m.unit as RxValues['unit']);
                  form.setValue('route', m.routes[0] as RxValues['route']);
                }
              },
            })}
          >
            <option value="">Choose…</option>
            {meds.data?.map((m) => (
              <option key={m.code} value={m.code}>
                {m.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field
        id="rx-dose"
        label="Dose"
        required
        error={e.dose?.message}
        hint={
          selected
            ? `${Number(selected.min_single_dose)}–${Number(selected.max_single_dose)} ${selected.unit}; max ${Number(selected.max_daily_dose)}/day`
            : undefined
        }
      >
        {(p) => <input {...p} inputMode="decimal" className={inputClassName} {...form.register('dose')} />}
      </Field>
      <Field id="rx-unit" label="Unit" required error={e.unit?.message}>
        {(p) => (
          <select {...p} className={inputClassName} {...form.register('unit')}>
            {['mg', 'mcg', 'g', 'ml', 'units'].map((u) => (
              <option key={u}>{u}</option>
            ))}
          </select>
        )}
      </Field>
      <Field id="rx-route" label="Route" required error={e.route?.message}>
        {(p) => (
          <select {...p} className={inputClassName} {...form.register('route')}>
            {['oral', 'iv', 'im', 'sc', 'topical', 'inhaled'].map((u) => (
              <option key={u}>{u}</option>
            ))}
          </select>
        )}
      </Field>
      <Field id="rx-freq" label="Times per day" required error={e.frequencyPerDay?.message}>
        {(p) => <input {...p} type="number" min={1} max={6} className={inputClassName} {...form.register('frequencyPerDay')} />}
      </Field>
      <Field id="rx-days" label="Days" required error={e.durationDays?.message}>
        {(p) => <input {...p} type="number" min={1} max={90} className={inputClassName} {...form.register('durationDays')} />}
      </Field>
      <div className="sm:col-span-3">
        <FormAlert message={error} />
        <SubmitButton pending={add.isPending} pendingLabel="Checking…" fullWidth={false}>
          Add prescription (draft)
        </SubmitButton>
      </div>
    </form>
  );
}

function LabOrderForm({ encounterId }: { encounterId: string }) {
  const tests = useData<{ code: string; name: string }[]>('lab-tests');
  const add = useAction('POST');
  const [code, setCode] = useState('');
  const [priority, setPriority] = useState('routine');
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate({ path: `encounters/${encounterId}/lab-orders`, body: { testCode: code, priority } });
      }}
    >
      <label className="text-sm">
        Test
        <select className={inputClassName} value={code} onChange={(e) => setCode(e.target.value)}>
          <option value="">Choose…</option>
          {tests.data?.map((t) => (
            <option key={t.code} value={t.code}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm">
        Priority
        <select className={inputClassName} value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option>routine</option>
          <option>urgent</option>
          <option>stat</option>
        </select>
      </label>
      <button className={btn} disabled={!code || add.isPending}>
        Order test
      </button>
      <span className="w-full">
        <FormAlert message={errorMessage(add.error)} />
      </span>
    </form>
  );
}

export function Encounter({ id }: { id: string }) {
  const { role } = useSession();
  const enc = useData<EncounterData>(`encounters/${id}`);
  return (
    <QueryState isLoading={enc.isLoading} error={enc.error}>
      {enc.data && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Status value={enc.data.status} /> Started {formatDateTime(enc.data.startedAt)} by {enc.data.providerName} ·{' '}
            <Link href={`/clinic/patients/${enc.data.patientId}`} className="text-indigo-700 underline">
              Patient record
            </Link>
            {enc.data.status === 'in_progress' && can(role, 'encounters:manage') && (
              <ActionButton path={`encounters/${id}/finish`} confirm="Finish this encounter?">
                Finish encounter
              </ActionButton>
            )}
          </div>
          <Card title="Notes and vitals">
            <Notes e={enc.data} />
          </Card>
          <Card title="Diagnoses">
            {enc.data.diagnoses.length ? (
              <ul className="mb-3 space-y-1 text-sm">
                {enc.data.diagnoses.map((d) => (
                  <li key={d.id}>
                    <span className="font-mono text-xs">{d.code}</span> {d.description} <Status value={d.kind} />
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>None yet.</Empty>
            )}
            {enc.data.status === 'in_progress' && role === 'doctor' && <Diagnosis id={id} />}
          </Card>
          <Card title="Prescriptions">
            {enc.data.prescriptions.length > 0 && (
              <Table caption="Prescriptions" head={['Medicine', 'Dose', 'Status', '']}>
                {enc.data.prescriptions.map((p) => (
                  <tr key={p.id}>
                    <td className="px-3 py-2">{p.medication_name}</td>
                    <td className="px-3 py-2">
                      {Number(p.dose)} {p.unit} {p.route}, {p.frequency_per_day}×/day, {p.duration_days} days
                    </td>
                    <td className="px-3 py-2">
                      <Status value={p.status} />
                    </td>
                    <td className="space-x-2 px-3 py-2">
                      {p.status === 'draft' && role === 'doctor' && <ActionButton path={`prescriptions/${p.id}/sign`}>Sign</ActionButton>}
                      {['draft', 'active'].includes(p.status) && role === 'doctor' && (
                        <ActionButton path={`prescriptions/${p.id}/cancel`} variant="danger" reason="Reason">
                          Cancel
                        </ActionButton>
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
            {enc.data.status === 'in_progress' && can(role, 'prescriptions:write') && (
              <div className="mt-4">
                <PrescriptionForm encounterId={id} />
              </div>
            )}
          </Card>
          <Card title="Lab orders">
            {enc.data.labOrders.length > 0 && (
              <ul className="mb-3 space-y-1 text-sm">
                {enc.data.labOrders.map((l) => (
                  <li key={l.id}>
                    {l.test_name} <span className="font-mono text-xs">{l.accession_number}</span> <Status value={l.priority} />{' '}
                    <Status value={l.status} />
                  </li>
                ))}
              </ul>
            )}
            {enc.data.status === 'in_progress' && can(role, 'labs:order') && <LabOrderForm encounterId={id} />}
          </Card>
        </div>
      )}
    </QueryState>
  );
}
