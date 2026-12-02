import { PageHeader } from '@/components/layout/PageHeader';
import { Reports } from '@/components/admin/Reports';

export default function Page() {
  return (
    <>
      <PageHeader title="Reports" description="Utilisation, waiting times, lab turnaround and the synthetic population." />
      <Reports />
    </>
  );
}
