import { PageHeader } from '@/components/layout/PageHeader';
import { InvoiceDetail } from '@/components/billing/Invoices';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <PageHeader title="Invoice" description="Issue, record payments or void." />
      <InvoiceDetail id={id} />
    </>
  );
}
