import { z } from 'zod';

/** Client-side checks for fast feedback. The API validates everything again; these are not security controls. */
export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(1, 'Email is required.').email('Enter a valid email address.'),
  password: z.string().min(1, 'Password is required.'),
});
export const otpSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code.'),
});

const name = z
  .string()
  .trim()
  .min(1, 'Required.')
  .max(60)
  .regex(/^[\p{L}' .-]+$/u, 'Use letters, spaces, apostrophes or hyphens.');
const optional = <T extends z.ZodTypeAny>(s: T) => z.union([z.literal(''), s]).optional();

export const registerSchema = z.object({
  givenName: name,
  familyName: name,
  dateOfBirth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date.')
    .refine((d) => d <= new Date().toISOString().slice(0, 10), 'Date of birth cannot be in the future.'),
  sex: z.enum(['female', 'male', 'other', 'unknown'], { errorMap: () => ({ message: 'Choose one.' }) }),
  phone: optional(
    z
      .string()
      .trim()
      .regex(/^\+[0-9]{8,15}$/, 'Use international format, e.g. +919800000000.'),
  ),
  email: optional(z.string().trim().email('Enter a valid email address.')),
  city: optional(z.string().trim().max(80)),
  treatment: z.boolean(),
  communications: z.boolean(),
  data_sharing: z.boolean(),
});

export const prescriptionSchema = z.object({
  medicationCode: z.string().min(1, 'Choose a medicine.'),
  dose: z.coerce.number({ invalid_type_error: 'Enter a number.' }).positive('Dose must be greater than zero.'),
  unit: z.enum(['mg', 'mcg', 'g', 'ml', 'units']),
  route: z.enum(['oral', 'iv', 'im', 'sc', 'topical', 'inhaled']),
  frequencyPerDay: z.coerce.number().int('Whole number.').min(1).max(6),
  durationDays: z.coerce.number().int('Whole number.').min(1).max(90),
  instructions: z.string().max(300).optional(),
});

export const labResultSchema = z.object({
  accessionNumber: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^ACC\d{6,}$/, 'Scan or type the accession number (ACC…).'),
  patientMrn: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^MRN\d{6,}$/, 'Type the MRN printed on the label.'),
  value: z
    .string()
    .trim()
    .min(1, 'A result value is required.')
    .refine((v) => Number.isFinite(Number(v)), 'Enter a number.'),
  unit: z.string().trim().min(1, 'Choose a unit.'),
});

export const breakGlassSchema = z.object({ reason: z.string().trim().min(20, 'Explain the emergency (at least 20 characters).').max(300) });
