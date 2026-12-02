import { PageHeader } from '@/components/layout/PageHeader';
import { LabReview } from '@/components/clinic/LabReview';

export default function Page() {
  return (
    <>
      <PageHeader title="Lab results" description="Review and verify results before patients can see them." />
      <LabReview />
    </>
  );
}
