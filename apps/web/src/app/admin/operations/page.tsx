import { PageHeader } from '@/components/layout/PageHeader';
import { Operations } from '@/components/admin/Operations';

export default function Page() {
  return (
    <>
      <PageHeader title="Jobs & integrations" description="Notifications, failed jobs and FHIR exchanges." />
      <Operations />
    </>
  );
}
