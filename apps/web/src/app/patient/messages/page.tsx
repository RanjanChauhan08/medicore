import { PageHeader } from '@/components/layout/PageHeader';
import { Messages } from '@/components/patient/Messages';

export default function Page() {
  return (
    <>
      <PageHeader title="Messages" description="Confirmations, reminders and alerts we sent you (sandbox)." />
      <Messages />
    </>
  );
}
