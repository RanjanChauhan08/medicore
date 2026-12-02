import { PageHeader } from '@/components/layout/PageHeader';
import { PatientOverview } from '@/components/patient/PatientOverview';

export default function Page() {
  return (
    <>
      <PageHeader title="Welcome" description="Your upcoming appointments and latest results." />
      <PatientOverview />
    </>
  );
}
