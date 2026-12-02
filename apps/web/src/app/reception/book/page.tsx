'use client';

import { useState } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { BookFor } from '@/components/reception/PatientDetail';
import { PatientSearch } from '@/components/shared/PatientSearch';
import { Card } from '@/components/ui/Card';
import { btnSecondary } from '@/components/ui/Table';
import type { Patient } from '@/lib/types';

export default function Page() {
  const [patient, setPatient] = useState<Patient | null>(null);
  return (
    <>
      <PageHeader title="Book an appointment" description="Choose the patient, then a doctor and a free time." />
      {patient ? (
        <Card title={`Booking for ${patient.givenName} ${patient.familyName} (${patient.mrn})`}>
          <button type="button" className={`${btnSecondary} mb-3`} onClick={() => setPatient(null)}>
            Change patient
          </button>
          <BookFor patientId={patient.id} />
        </Card>
      ) : (
        <Card title="Choose the patient">
          <PatientSearch
            action={(p) => (
              <button type="button" className={btnSecondary} onClick={() => setPatient(p)}>
                Select
              </button>
            )}
          />
        </Card>
      )}
    </>
  );
}
