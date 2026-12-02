'use client';

import { useData } from '@/lib/queries';

export interface Profile {
  id: string;
  name: string;
  role: string;
  patient_id: string | null;
  mrn: string | null;
  department_id: string | null;
  department_name: string | null;
  timezone: string | null;
}
export const useProfile = () => useData<Profile>('me/profile');
