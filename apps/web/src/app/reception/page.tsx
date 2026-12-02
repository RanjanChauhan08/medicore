import { PageHeader } from '@/components/layout/PageHeader';
import { AppointmentDay } from '@/components/reception/Today';

export default function Page() {
  return (
    <>
      <PageHeader title="Front desk" description="Check patients in, record no-shows and manage the day." />
      <AppointmentDay />
    </>
  );
}
