'use client';

import Link from 'next/link';
import { PageHeader } from '@/components/layout/PageHeader';
import { Card } from '@/components/ui/Card';
import { PatientSearch } from '@/components/shared/PatientSearch';
import { RegisterPatient } from '@/components/reception/RegisterPatient';

export default function Page() {
  return (
    <>
      <PageHeader title="Patients" description="Find or register patients. All records must be synthetic." />
      <div className="grid gap-6 xl:grid-cols-2">
        <Card title="Find a patient">
          <PatientSearch
            action={(p) => (
              <Link className="text-indigo-700 underline" href={`/reception/patients/${p.id}`}>
                Open
              </Link>
            )}
          />
        </Card>
        <Card title="Register a new patient">
          <RegisterPatient />
        </Card>
      </div>
    </>
  );
}
