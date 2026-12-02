import { PageHeader } from '@/components/layout/PageHeader';
import { NewInvoice } from '@/components/billing/Invoices';

export default function Page() {
  return (
    <>
      <PageHeader title="New invoice" description="Invoice a finished visit or other services." />
      <NewInvoice />
    </>
  );
}
