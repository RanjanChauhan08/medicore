import type { Role } from './auth/roles';

export interface NavItem {
  href: string;
  label: string;
}

const NAV: Record<string, NavItem[]> = {
  patient: [
    { href: '/patient', label: 'Overview' },
    { href: '/patient/appointments', label: 'Appointments' },
    { href: '/patient/record', label: 'My health record' },
    { href: '/patient/consents', label: 'Consents & privacy' },
    { href: '/patient/bills', label: 'Bills' },
    { href: '/patient/messages', label: 'Messages' },
  ],
  receptionist: [
    { href: '/reception', label: 'Today' },
    { href: '/reception/patients', label: 'Patients' },
    { href: '/reception/book', label: 'Book appointment' },
    { href: '/reception/waitlist', label: 'Waiting list' },
    { href: '/reception/fhir', label: 'FHIR import' },
  ],
  clinic: [
    { href: '/clinic', label: 'My schedule' },
    { href: '/clinic/patients', label: 'My patients' },
    { href: '/clinic/labs', label: 'Lab results' },
  ],
  lab: [{ href: '/lab', label: 'Worklist' }],
  billing: [
    { href: '/billing', label: 'Invoices' },
    { href: '/billing/new', label: 'New invoice' },
  ],
  admin: [
    { href: '/admin', label: 'Reports' },
    { href: '/admin/users', label: 'Staff & roles' },
    { href: '/admin/schedules', label: 'Departments & hours' },
    { href: '/admin/audit', label: 'Audit trail' },
    { href: '/admin/security', label: 'Access & security' },
    { href: '/admin/operations', label: 'Jobs & integrations' },
  ],
};

export function navFor(role: Role): NavItem[] {
  if (role === 'doctor' || role === 'nurse') return NAV.clinic!;
  if (role === 'lab_technician') return NAV.lab!;
  if (role === 'billing_officer') return NAV.billing!;
  if (role === 'hospital_admin') return NAV.admin!;
  if (role === 'receptionist') return NAV.receptionist!;
  return NAV.patient!;
}
