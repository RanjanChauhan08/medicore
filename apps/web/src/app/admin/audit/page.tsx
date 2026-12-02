import { PageHeader } from '@/components/layout/PageHeader';
import { Audit } from '@/components/admin/Audit';

export default function Page() {
  return (
    <>
      <PageHeader title="Audit trail" description="Every important change, append-only." />
      <Audit />
    </>
  );
}
