'use client';

import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { Table } from '@/components/ui/Table';
import { Empty, KeyValue, Status } from '@/components/shared';
import { formatDate, formatDateTime } from '@/lib/format';
import { useData } from '@/lib/queries';
import { useProfile } from './usePatientId';

export interface Summary {
  patient: {
    mrn: string;
    givenName: string;
    familyName: string;
    dateOfBirth: string;
    sex: string;
    phone?: string;
    email?: string;
    city?: string;
  };
  accessBasis: string;
  allergies: { id: string; substance: string; reaction: string | null; severity: string }[];
  diagnoses: { id: string; code: string; description: string; kind: string; created_at: string }[];
  medications: {
    id: string;
    medication_name: string;
    dose: string;
    unit: string;
    route: string;
    frequency_per_day: number;
    duration_days: number;
    status: string;
  }[];
  labResults: {
    id: string;
    test_name: string;
    status: string;
    value: string | null;
    unit: string | null;
    flag: string | null;
    ref_low: string | null;
    ref_high: string | null;
    resulted_at: string | null;
  }[];
  upcomingAppointments: { id: string; starts_at: string; timezone: string; provider_name: string; status: string }[];
  consents: { type: string; status: string }[];
  careTeam: { id: string; user_id: string; name: string; role: string; relationship: string; ends_at: string | null }[];
}

/** The clinical summary. Used by the patient portal and (with more data) by clinicians. */
export function RecordView({ data }: { data: Summary }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Details">
        <KeyValue
          items={[
            [
              'MRN',
              <span key="m" className="font-mono">
                {data.patient.mrn}
              </span>,
            ],
            ['Name', `${data.patient.givenName} ${data.patient.familyName}`],
            ['Date of birth', formatDate(data.patient.dateOfBirth)],
            ['Sex', data.patient.sex],
          ]}
        />
      </Card>
      <Card title="Allergies">
        {data.allergies.length ? (
          <ul className="space-y-1 text-sm">
            {data.allergies.map((a) => (
              <li key={a.id}>
                <strong className="capitalize">{a.substance}</strong> — {a.reaction ?? 'reaction not recorded'}{' '}
                <Status value={a.severity} />
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No allergies recorded.</Empty>
        )}
      </Card>
      <Card title="Diagnoses">
        {data.diagnoses.length ? (
          <ul className="space-y-1 text-sm">
            {data.diagnoses.map((d) => (
              <li key={d.id}>
                <span className="font-mono text-xs">{d.code}</span> {d.description} <Status value={d.kind} />
              </li>
            ))}
          </ul>
        ) : (
          <Empty>None recorded.</Empty>
        )}
      </Card>
      <Card title="Medications">
        {data.medications.length ? (
          <ul className="space-y-1 text-sm">
            {data.medications.map((m) => (
              <li key={m.id}>
                <strong>{m.medication_name}</strong> {Number(m.dose)} {m.unit} {m.route}, {m.frequency_per_day}× a day for {m.duration_days}{' '}
                days <Status value={m.status} />
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No current medications.</Empty>
        )}
      </Card>
      <Card title="Test results" className="lg:col-span-2">
        {data.labResults.length ? (
          <Table caption="Test results" head={['Test', 'Result', 'Reference range', 'Flag', 'Status', 'Date']}>
            {data.labResults.map((r) => (
              <tr key={r.id}>
                <td className="px-3 py-2">{r.test_name}</td>
                <td className="px-3 py-2">{r.value !== null ? `${Number(r.value)} ${r.unit}` : '—'}</td>
                <td className="px-3 py-2">
                  {r.ref_low !== null || r.ref_high !== null
                    ? `${r.ref_low !== null ? Number(r.ref_low) : ''}–${r.ref_high !== null ? Number(r.ref_high) : ''}`
                    : '—'}
                </td>
                <td className="px-3 py-2">
                  <Status value={r.flag} />
                </td>
                <td className="px-3 py-2">
                  <Status value={r.status} />
                </td>
                <td className="px-3 py-2">{formatDateTime(r.resulted_at)}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No results.</Empty>
        )}
      </Card>
    </div>
  );
}

export function PatientRecord() {
  const profile = useProfile();
  const summary = useData<Summary>(profile.data?.patient_id ? `patients/${profile.data.patient_id}/summary` : null);
  return (
    <QueryState isLoading={profile.isLoading || summary.isLoading} error={profile.error ?? summary.error}>
      {summary.data && <RecordView data={summary.data} />}
      <p className="mt-4 text-xs text-slate-500">
        This record is for information. It does not give medical advice; please discuss your results with your care team.
      </p>
    </QueryState>
  );
}
