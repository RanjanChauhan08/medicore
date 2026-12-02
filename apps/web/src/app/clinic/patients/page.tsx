import { PageHeader } from '@/components/layout/PageHeader';
import { MyPatients } from '@/components/clinic/MyPatients';

export default function Page() {
  return (
    <>
      <PageHeader title="My patients" description="Patients you have a care relationship with." />
      <MyPatients />
    </>
  );
}
