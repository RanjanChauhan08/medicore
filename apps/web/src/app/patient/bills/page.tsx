import { PageHeader } from '@/components/layout/PageHeader';
import { PatientBills } from '@/components/patient/PatientBills';

export default function Page() {
  return (
    <>
      <PageHeader title="Bills" description="Invoices issued to you (simulated billing)." />
      <PatientBills />
    </>
  );
}
