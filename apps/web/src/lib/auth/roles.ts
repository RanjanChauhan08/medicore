export const ROLES = ['patient', 'receptionist', 'doctor', 'nurse', 'lab_technician', 'billing_officer', 'hospital_admin'] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export const ROLE_LABELS: Record<Role, string> = {
  patient: 'Patient',
  receptionist: 'Receptionist',
  doctor: 'Doctor',
  nurse: 'Nurse',
  lab_technician: 'Lab technician',
  billing_officer: 'Billing officer',
  hospital_admin: 'Hospital administrator',
};

/** Each role has its own area of the app. */
export const AREA: Record<Role, string> = {
  patient: '/patient',
  receptionist: '/reception',
  doctor: '/clinic',
  nurse: '/clinic',
  lab_technician: '/lab',
  billing_officer: '/billing',
  hospital_admin: '/admin',
};
export const homeFor = (role: Role) => AREA[role];

/**
 * UI-level permissions decide which links and buttons are shown. The API enforces the same rules (and
 * the record-level ones) on every request, so hiding a button is a convenience, never the control.
 */
const UI_PERMISSIONS = {
  'encounters:manage': ['doctor'],
  'prescriptions:write': ['doctor'],
  'labs:order': ['doctor'],
  'labs:verify': ['doctor'],
  'vitals:record': ['doctor', 'nurse'],
  'careteam:assign': ['doctor'],
  break_glass: ['doctor', 'nurse'],
  'appointments:checkin': ['receptionist', 'nurse'],
  'fhir:export': ['doctor'],
} as const satisfies Record<string, readonly Role[]>;
export type UiPermission = keyof typeof UI_PERMISSIONS;
export const can = (role: Role, p: UiPermission) => (UI_PERMISSIONS[p] as readonly Role[]).includes(role);

const AREAS = ['/patient', '/reception', '/clinic', '/lab', '/billing', '/admin'];
const matches = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);
export const isProtectedPath = (pathname: string) => AREAS.some((a) => matches(pathname, a));

export function canAccess(role: Role, pathname: string): boolean {
  const area = AREAS.find((a) => matches(pathname, a));
  return !area || AREA[role] === area;
}
