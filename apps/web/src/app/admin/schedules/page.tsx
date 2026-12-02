import { PageHeader } from '@/components/layout/PageHeader';
import { Schedules } from '@/components/admin/Schedules';

export default function Page() {
  return (
    <>
      <PageHeader title="Departments & hours" description="Working hours are set in each doctor’s own time zone." />
      <Schedules />
    </>
  );
}
