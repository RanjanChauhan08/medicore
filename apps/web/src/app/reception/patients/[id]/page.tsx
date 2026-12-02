import { PageHeader } from '@/components/layout/PageHeader';
import { ReceptionPatientDetail } from '@/components/reception/PatientDetail';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <PageHeader title="Patient" description="Demographics, consents and appointments." />
      <ReceptionPatientDetail id={id} />
    </>
  );
}
