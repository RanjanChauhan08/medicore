import { PageHeader } from '@/components/layout/PageHeader';
import { PatientConsents } from '@/components/patient/PatientConsents';

export default function Page() {
  return (
    <>
      <PageHeader title="Consents & privacy" description="Decide how your data is used and see who has accessed your record." />
      <PatientConsents />
    </>
  );
}
