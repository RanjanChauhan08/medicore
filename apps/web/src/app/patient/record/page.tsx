import { PageHeader } from '@/components/layout/PageHeader';
import { PatientRecord } from '@/components/patient/PatientRecord';

export default function Page() {
  return (
    <>
      <PageHeader title="My health record" description="Allergies, diagnoses, medicines and reviewed test results." />
      <PatientRecord />
    </>
  );
}
