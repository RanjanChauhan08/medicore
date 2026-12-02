import { PageHeader } from '@/components/layout/PageHeader';
import { Users } from '@/components/admin/Users';

export default function Page() {
  return (
    <>
      <PageHeader title="Staff & roles" description="Least-privilege roles. Changes need password re-entry and end the user’s sessions." />
      <Users />
    </>
  );
}
