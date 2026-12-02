import { PageHeader } from '@/components/layout/PageHeader';
import { Waitlist } from '@/components/reception/Waitlist';

export default function Page() {
  return (
    <>
      <PageHeader title="Waiting list" description="Patients waiting for an earlier slot. Freed slots are offered automatically." />
      <Waitlist />
    </>
  );
}
