/** Synthetic demo accounts (shown on the login page only when SHOW_DEMO_ACCOUNTS=true). */
export const DEMO_ACCOUNTS = [
  { email: 'asha.patient@medicore.test', role: 'Patient' },
  { email: 'reception@medicore.test', role: 'Receptionist' },
  { email: 'dr.mehta@medicore.test', role: 'Doctor (General Medicine)' },
  { email: 'dr.rao@medicore.test', role: 'Doctor (Cardiology)' },
  { email: 'nurse.thomas@medicore.test', role: 'Nurse' },
  { email: 'lab@medicore.test', role: 'Lab technician' },
  { email: 'billing@medicore.test', role: 'Billing officer' },
  { email: 'admin@medicore.test', role: 'Hospital administrator' },
] as const;
export const DEMO_PASSWORD = 'Password123!';
