import { PageHeader } from '@/components/layout/PageHeader';
import { PatientChart } from '@/components/clinic/PatientChart';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <PageHeader title="Patient record" description="Access to this record is logged." />
      <PatientChart id={id} />
    </>
  );
}
