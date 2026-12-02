import { PageHeader } from '@/components/layout/PageHeader';
import { PatientAppointments } from '@/components/patient/PatientAppointments';

export default function Page() {
  return (
    <>
      <PageHeader title="Appointments" description="Book, view or cancel appointments. Times are shown in the clinic’s time zone." />
      <PatientAppointments />
    </>
  );
}
