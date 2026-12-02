'use client';

import Link from 'next/link';
import { Card } from '@/components/ui/Card';
import { PatientSearch } from '@/components/shared/PatientSearch';

export function MyPatients() {
  return (
    <Card title="Patients on my care team">
      <PatientSearch
        action={(p) => (
          <Link className="text-indigo-700 underline" href={`/clinic/patients/${p.id}`}>
            Open record
          </Link>
        )}
      />
      <p className="mt-3 text-xs text-slate-500">
        Only patients you have a care relationship with are listed. Other records need break-glass access, which is audited.
      </p>
    </Card>
  );
}
