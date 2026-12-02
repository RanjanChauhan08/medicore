import { PageHeader } from '@/components/layout/PageHeader';
import { Worklist } from '@/components/lab/Worklist';

export default function Page() {
  return (
    <>
      <PageHeader
        title="Laboratory"
        description="Collect, process and report specimens. Results need the label’s accession number and MRN."
      />
      <Worklist />
    </>
  );
}
