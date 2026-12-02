import { PageHeader } from '@/components/layout/PageHeader';
import { FhirImport } from '@/components/reception/FhirImport';

export default function Page() {
  return (
    <>
      <PageHeader title="FHIR import" description="Import synthetic patients from the FHIR sandbox." />
      <FhirImport />
    </>
  );
}
