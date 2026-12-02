export interface Patient {
  id: string;
  mrn: string;
  givenName: string;
  familyName: string;
  dateOfBirth: string;
  sex: string;
  phone?: string | null;
  email?: string | null;
  city?: string | null;
  version?: number;
  accessBasis?: string;
  hasPortalAccount?: boolean;
}

export interface Appointment {
  id: string;
  patientId: string;
  patientName: string;
  mrn: string;
  providerId: string;
  providerName: string;
  departmentName: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  localTime: string;
  type: string;
  reason: string | null;
  status: string;
  cancelReason: string | null;
}

export interface Slot {
  startsAt: string;
  endsAt: string;
  localStart: string;
  localEnd: string;
}

export interface Provider {
  id: string;
  name: string;
  specialty: string | null;
  timezone: string;
  department_id: string;
  department_name: string;
}

export interface LabOrder {
  id: string;
  test_code: string;
  test_name: string;
  priority: string;
  status: string;
  accession_number: string;
  mrn: string;
  patient_name: string;
  patient_id: string;
  date_of_birth: string;
  test_unit: string;
  value: string | null;
  result_unit: string | null;
  flag: string | null;
  ref_low: string | null;
  ref_high: string | null;
  ordered_by_name: string;
  created_at: string;
  resulted_at: string | null;
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  patientId: string;
  patientName: string;
  mrn: string;
  status: string;
  total: string;
  paid: string;
  outstanding: string;
  currency: string;
  issuedAt: string | null;
  dueDate: string | null;
  lines: { id: number; service_code: string; description: string; quantity: number; unitPrice: string; amount: string }[];
  payments: { id: string; amount: string; method: string; created_at: string }[];
}
