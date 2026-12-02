import { PageHeader } from '@/components/layout/PageHeader';
import { Encounter } from '@/components/clinic/Encounter';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <PageHeader title="Encounter" description="Notes, vitals, diagnoses, prescriptions and tests." />
      <Encounter id={id} />
    </>
  );
}
