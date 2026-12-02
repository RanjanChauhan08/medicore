export type Tone = 'gray' | 'blue' | 'amber' | 'green' | 'red' | 'indigo';

/** Shows an instant in a given IANA zone (the doctor's or the browser's). */
export function formatDateTime(value: string | null | undefined, timeZone?: string): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
    timeZoneName: timeZone ? 'short' : undefined,
  });
}
export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(`${value.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
export const today = () => new Date().toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
export const ageFrom = (dob: string) => Math.floor((Date.now() - new Date(`${dob}T00:00:00Z`).getTime()) / (365.25 * 86_400_000));
export const label = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export const STATUS_TONE: Record<string, Tone> = {
  booked: 'blue',
  checked_in: 'indigo',
  in_progress: 'amber',
  completed: 'green',
  finished: 'green',
  cancelled: 'gray',
  no_show: 'red',
  draft: 'gray',
  active: 'green',
  ordered: 'blue',
  collected: 'indigo',
  resulted: 'amber',
  verified: 'green',
  issued: 'blue',
  paid: 'green',
  void: 'gray',
  granted: 'green',
  revoked: 'red',
  not_recorded: 'gray',
  waiting: 'blue',
  offered: 'amber',
  expired: 'gray',
  queued: 'blue',
  running: 'indigo',
  succeeded: 'green',
  failed: 'red',
  blocked: 'red',
  normal: 'green',
  low: 'amber',
  high: 'amber',
  critical_low: 'red',
  critical_high: 'red',
  allowed: 'green',
  denied: 'red',
};
