import { PageHeader } from '@/components/layout/PageHeader';
import { InvoiceList } from '@/components/billing/Invoices';

export default function Page() {
  return (
    <>
      <PageHeader title="Billing" description="Invoices and simulated payments." />
      <InvoiceList />
    </>
  );
}
