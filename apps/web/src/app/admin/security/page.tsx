import { PageHeader } from '@/components/layout/PageHeader';
import { SecurityView } from '@/components/admin/Audit';

export default function Page() {
  return (
    <>
      <PageHeader title="Access & security" description="Refused access, suspicious patterns and break-glass use." />
      <SecurityView />
    </>
  );
}
