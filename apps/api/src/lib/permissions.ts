/**
 * Role-based access (least privilege). This answers "may this ROLE ever do X?". Whether the user may do
 * it to THIS patient's record is decided separately by lib/access.ts (care relationship, consent).
 */
export const ROLES = ['patient', 'receptionist', 'doctor', 'nurse', 'lab_technician', 'billing_officer', 'hospital_admin'] as const;
export type Role = (typeof ROLES)[number];
export const STAFF_ROLES: Role[] = ['receptionist', 'doctor', 'nurse', 'lab_technician', 'billing_officer', 'hospital_admin'];
export const CLINICIANS: Role[] = ['doctor', 'nurse'];

const PERMISSIONS = {
  // Patient records
  'patients:register': ['receptionist'],
  'patients:search_all': ['receptionist', 'billing_officer'],
  'patients:update_demographics': ['receptionist', 'patient'],
  'patients:read_demographics': ['patient', 'receptionist', 'doctor', 'nurse', 'lab_technician', 'billing_officer'],
  'clinical:read': ['patient', 'doctor', 'nurse'],
  'allergies:write': ['doctor', 'nurse'],
  'careteam:assign': ['doctor', 'hospital_admin'],
  break_glass: ['doctor', 'nurse'],
  'consents:read': ['patient', 'receptionist', 'doctor', 'nurse'],
  'consents:record': ['patient', 'receptionist'],
  'access_log:read': ['patient', 'hospital_admin'],
  // Scheduling
  'appointments:book': ['patient', 'receptionist'],
  'appointments:read_all': ['receptionist'],
  'appointments:checkin': ['receptionist', 'nurse'],
  'appointments:cancel': ['patient', 'receptionist', 'doctor'],
  'waitlist:manage': ['receptionist'],
  'schedules:manage': ['hospital_admin'],
  // Clinical workflow
  'encounters:manage': ['doctor'],
  'vitals:record': ['doctor', 'nurse'],
  'diagnoses:write': ['doctor'],
  'prescriptions:write': ['doctor'],
  'labs:order': ['doctor'],
  'labs:collect': ['nurse', 'lab_technician'],
  'labs:process': ['lab_technician'],
  'labs:verify': ['doctor'],
  'labs:worklist': ['lab_technician', 'nurse'],
  // Billing
  'billing:manage': ['billing_officer'],
  'billing:read_own': ['patient'],
  // Interoperability
  'fhir:export': ['doctor'],
  'fhir:import': ['receptionist'],
  'fhir:status': ['hospital_admin', 'doctor', 'receptionist'],
  // Administration (no clinical content: the administrator manages the system, not patient care)
  'departments:manage': ['hospital_admin'],
  'users:manage': ['hospital_admin'],
  'audit:read': ['hospital_admin'],
  'reports:read': ['hospital_admin'],
  'jobs:manage': ['hospital_admin'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

export const isStaff = (role: Role) => role !== 'patient';
export const isClinician = (role: Role) => role === 'doctor' || role === 'nurse';
export const permissionMatrix = () => PERMISSIONS;
