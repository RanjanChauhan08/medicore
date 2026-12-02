import { PageHeader } from '@/components/layout/PageHeader';
import { Schedule } from '@/components/clinic/Schedule';

export default function Page() {
  return (
    <>
      <PageHeader title="Schedule" description="Appointments for the day; start the visit once the patient is checked in." />
      <Schedule />
    </>
  );
}
