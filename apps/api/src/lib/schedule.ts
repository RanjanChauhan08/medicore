/**
 * Provider availability and time zones. Working hours are stored as wall-clock times in the provider's
 * zone; slots are generated per calendar date in that zone and converted to UTC instants, so a daylight-
 * saving change moves the UTC time of "09:00" rather than shifting the clinic's day. Local times that do
 * not exist (spring-forward gap) are skipped; ambiguous ones (fall-back overlap) use the first occurrence,
 * and slots are spaced in real elapsed time.
 */
import { DateTime, IANAZone } from 'luxon';

export interface ScheduleRule {
  weekday: number; // ISO 1..7
  start_time: string; // HH:MM[:SS]
  end_time: string;
  slot_minutes: number;
  timezone: string;
}

export interface Interval {
  starts_at: Date | string;
  ends_at: Date | string;
}

export interface Slot {
  startsAt: string;
  endsAt: string;
  localStart: string;
  localEnd: string;
}

export const isValidZone = (zone: string) => IANAZone.isValidZone(zone);

const hm = (t: string) => t.slice(0, 5);

/**
 * A wall-clock time on a date in a zone. A time inside a spring-forward gap does not exist; it is moved
 * to the first instant after the gap (so a 01:00-03:00 block on that day effectively starts at 02:00).
 */
function localDateTime(date: string, time: string, zone: string): DateTime | null {
  const dt = DateTime.fromISO(`${date}T${hm(time)}`, { zone });
  return dt.isValid ? dt : null;
}

const overlaps = (aStart: number, aEnd: number, b: Interval) =>
  aStart < new Date(b.ends_at).getTime() && aEnd > new Date(b.starts_at).getTime();

/** All slots on `date` (YYYY-MM-DD in the provider's zone), minus booked or blocked time and past slots. */
export function availableSlots(date: string, rules: ScheduleRule[], busy: Interval[], now = new Date()): Slot[] {
  const slots: Slot[] = [];
  for (const rule of rules) {
    const day = DateTime.fromISO(date, { zone: rule.timezone });
    if (!day.isValid || day.weekday !== rule.weekday) continue;
    const open = localDateTime(date, rule.start_time, rule.timezone);
    const close = localDateTime(date, rule.end_time, rule.timezone);
    if (!open || !close) continue;
    for (let s = open; s.plus({ minutes: rule.slot_minutes }) <= close; s = s.plus({ minutes: rule.slot_minutes })) {
      const e = s.plus({ minutes: rule.slot_minutes });
      const start = s.toMillis();
      const end = e.toMillis();
      if (start <= now.getTime()) continue;
      if (busy.some((b) => overlaps(start, end, b))) continue;
      slots.push({
        startsAt: s.toUTC().toISO()!,
        endsAt: e.toUTC().toISO()!,
        localStart: s.toFormat('HH:mm'),
        localEnd: e.toFormat('HH:mm'),
      });
    }
  }
  return slots.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export type FitResult = { ok: true; slotMinutes: number } | { ok: false; reason: 'OUTSIDE_WORKING_HOURS' | 'NOT_ON_SLOT_BOUNDARY' };

/**
 * Does [start, end) fall inside one working block, start on a slot boundary and last whole slots?
 * Checked in the provider's own zone.
 */
export function fitsSchedule(start: Date, end: Date, rules: ScheduleRule[]): FitResult {
  let sawBlock = false;
  for (const rule of rules) {
    const s = DateTime.fromJSDate(start, { zone: rule.timezone });
    const e = DateTime.fromJSDate(end, { zone: rule.timezone });
    if (s.weekday !== rule.weekday || s.toISODate() !== e.minus({ milliseconds: 1 }).toISODate()) continue;
    const open = localDateTime(s.toISODate()!, rule.start_time, rule.timezone);
    const close = localDateTime(s.toISODate()!, rule.end_time, rule.timezone);
    if (!open || !close || s < open || e > close) continue;
    sawBlock = true;
    const fromOpen = s.diff(open, 'minutes').minutes;
    const length = e.diff(s, 'minutes').minutes;
    if (fromOpen % rule.slot_minutes === 0 && length > 0 && length % rule.slot_minutes === 0)
      return { ok: true, slotMinutes: rule.slot_minutes };
  }
  return { ok: false, reason: sawBlock ? 'NOT_ON_SLOT_BOUNDARY' : 'OUTSIDE_WORKING_HOURS' };
}

/** Formats an instant for messages in the patient's or provider's zone, e.g. "Mon 8 Dec 2026, 09:30 (IST)". */
export function formatLocal(instant: Date | string, zone: string): string {
  return DateTime.fromJSDate(new Date(instant), { zone }).toFormat("ccc d LLL yyyy, HH:mm '('ZZZZ')'");
}
