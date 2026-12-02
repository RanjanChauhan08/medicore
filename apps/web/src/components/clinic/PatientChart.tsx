'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Field, inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { SubmitButton } from '@/components/forms/SubmitButton';
import { RecordView, type Summary } from '@/components/patient/PatientRecord';
import { useSession } from '@/components/providers/SessionContext';
import { ActionButton, Empty, errorMessage, Notice, Status } from '@/components/shared';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btn, Table } from '@/components/ui/Table';
import { can } from '@/lib/auth/roles';
import { ApiError } from '@/lib/bff';
import { formatDateTime, label } from '@/lib/format';
import { useAction, useData } from '@/lib/queries';
import { breakGlassSchema } from '@/lib/validation/schemas';

/** Shown when the record is not visible: a clinician can request audited, time-limited emergency access. */
function BreakGlass({ patientId }: { patientId: string }) {
  const action = useAction('POST');
  const form = useForm<{ reason: string }>({ resolver: zodResolver(breakGlassSchema), defaultValues: { reason: '' } });
  return (
    <Card title="No access to this record">
      <p className="mb-3 text-sm text-slate-700">
        You are not on this patient&apos;s care team, so the record is hidden (this attempt was logged). In an emergency you can use
        break-glass access: it lasts 4 hours, is recorded in the audit trail, the patient can see it, and administrators are alerted.
      </p>
      <form
        noValidate
        className="space-y-3"
        onSubmit={form.handleSubmit((v) => action.mutate({ path: `patients/${patientId}/break-glass`, body: v }))}
      >
        <Field id="bg-reason" label="Reason for emergency access" required error={form.formState.errors.reason?.message}>
          {(p) => <textarea {...p} rows={3} className={inputClassName} {...form.register('reason')} />}
        </Field>
        <FormAlert message={errorMessage(action.error)} />
        <SubmitButton pending={action.isPending} pendingLabel="Requesting…" fullWidth={false}>
          Use emergency access
        </SubmitButton>
      </form>
    </Card>
  );
}

function CareTeam({ patientId, team }: { patientId: string; team: Summary['careTeam'] }) {
  const { role } = useSession();
  const nurses = useData<{ id: string; name: string; department_name: string }[]>(
    can(role, 'careteam:assign') ? 'me/colleagues?role=nurse' : null,
  );
  const [nurse, setNurse] = useState('');
  return (
    <Card title="Care team">
      <ul className="mb-3 space-y-1 text-sm">
        {team.map((m) => (
          <li key={m.id} className="flex items-center justify-between gap-2">
            <span>
              {m.name} <span className="text-slate-500">({label(m.relationship)})</span>
              {m.ends_at && <span className="text-xs text-amber-700"> until {formatDateTime(m.ends_at)}</span>}
            </span>
            {can(role, 'careteam:assign') && m.relationship === 'nurse' && (
              <ActionButton path={`patients/${patientId}/care-team/${m.id}`} method="DELETE" variant="secondary" confirm="Remove?">
                Remove
              </ActionButton>
            )}
          </li>
        ))}
      </ul>
      {can(role, 'careteam:assign') && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-sm">
            Assign nurse
            <select className={inputClassName} value={nurse} onChange={(e) => setNurse(e.target.value)}>
              <option value="">Choose…</option>
              {nurses.data?.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name} ({n.department_name})
                </option>
              ))}
            </select>
          </label>
          {nurse && (
            <ActionButton path={`patients/${patientId}/care-team`} body={{ userId: nurse, relationship: 'nurse' }}>
              Assign
            </ActionButton>
          )}
        </div>
      )}
    </Card>
  );
}

export function PatientChart({ id }: { id: string }) {
  const { role } = useSession();
  const summary = useData<Summary>(`patients/${id}/summary`);
  const encounters = useData<
    { id: string; status: string; startedAt: string; providerName: string; chiefComplaint: string | null; departmentName: string }[]
  >(summary.data ? `patients/${id}/encounters` : null);
  if (summary.error instanceof ApiError && summary.error.status === 404) return <BreakGlass patientId={id} />;
  return (
    <QueryState isLoading={summary.isLoading} error={summary.error}>
      {summary.data && (
        <div className="space-y-4">
          {summary.data.accessBasis === 'break_glass' && (
            <Notice tone="warning">You are using emergency (break-glass) access. Every action is audited.</Notice>
          )}
          <RecordView data={summary.data} />
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Encounters">
              {encounters.data?.length ? (
                <Table caption="Encounters" head={['Started', 'Doctor', 'Complaint', 'Status']}>
                  {encounters.data.map((e) => (
                    <tr key={e.id}>
                      <td className="px-3 py-2">
                        <Link className="text-indigo-700 underline" href={`/clinic/encounters/${e.id}`}>
                          {formatDateTime(e.startedAt)}
                        </Link>
                      </td>
                      <td className="px-3 py-2">{e.providerName}</td>
                      <td className="px-3 py-2">{e.chiefComplaint ?? '—'}</td>
                      <td className="px-3 py-2">
                        <Status value={e.status} />
                      </td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <Empty>No encounters.</Empty>
              )}
            </Card>
            <CareTeam patientId={id} team={summary.data.careTeam} />
            {can(role, 'fhir:export') && (
              <Card title="Share via FHIR">
                <p className="mb-2 text-sm text-slate-600">
                  Sends Patient, Appointments, Encounters and verified results to the FHIR server. Requires the patient&apos;s data-sharing
                  consent.
                </p>
                <ActionButton path="fhir/exports" body={{ patientId: id }} done="Export queued — see Jobs & integrations for the result.">
                  Export record
                </ActionButton>
              </Card>
            )}
            <Card title="Allergy">
              <AddAllergy patientId={id} />
            </Card>
          </div>
        </div>
      )}
    </QueryState>
  );
}

function AddAllergy({ patientId }: { patientId: string }) {
  const add = useAction('POST');
  const [substance, setSubstance] = useState('');
  const [severity, setSeverity] = useState('moderate');
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate({ path: `patients/${patientId}/allergies`, body: { substance, severity } }, { onSuccess: () => setSubstance('') });
      }}
    >
      <label className="text-sm">
        Substance
        <input className={inputClassName} value={substance} onChange={(e) => setSubstance(e.target.value)} />
      </label>
      <label className="text-sm">
        Severity
        <select className={inputClassName} value={severity} onChange={(e) => setSeverity(e.target.value)}>
          <option>mild</option>
          <option>moderate</option>
          <option>severe</option>
        </select>
      </label>
      <button className={btn} disabled={add.isPending || substance.trim().length < 2}>
        Record
      </button>
      <span className="w-full">
        <FormAlert message={errorMessage(add.error)} />
      </span>
    </form>
  );
}
