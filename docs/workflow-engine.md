# Appointment and care workflow engine (Assessment 07)

## Provider availability and time zones

Doctors' weekly hours are stored as **wall-clock times in the doctor's IANA zone** (`provider_schedules`). Slots are
generated per calendar date in that zone and converted to UTC (`lib/schedule.ts`, luxon):

- a DST change moves the UTC time of "09:00", not the clinic's day;
- local times inside a spring-forward gap do not exist: a block starting in the gap starts at the first instant
  after it (unit-tested on 29 Mar 2026, Europe/London), slots never fall in the gap;
- fall-back: ambiguous times use the first occurrence; slots are spaced in real elapsed time;
- the API only accepts instants with an offset (`2026-12-08T10:30:00+05:30`); responses carry UTC plus the local
  display string, the UI always shows the doctor's zone.

Seeded: Asia/Kolkata doctors (UTC+5:30, no DST) and Dr Evans in Europe/London (GMT/BST).

## Booking rules (server-enforced)

At least 5 minutes ahead, within `BOOKING_HORIZON_DAYS` (90); inside one working block; on the slot grid and whole
slots; not in blocked time (leave); doctor active; patient visible to the caller (patients book only for
themselves). **Conflicts**: the exclusion constraints make overlapping live appointments impossible for the doctor
(`APPOINTMENT_CONFLICT`) and for the patient (`PATIENT_DOUBLE_BOOKED`), regardless of concurrency.

## State machines (`lib/state.ts`)

```
appointment:  booked → checked_in → in_progress → completed
              booked|checked_in → cancelled | no_show
encounter:    in_progress → finished | cancelled
prescription: draft → active (signed) → completed;  draft|active → cancelled (reason)
lab order:    ordered → collected → in_progress → resulted → verified;  resulted|verified → resulted (amendment)
              ordered|collected → cancelled
invoice:      draft → issued → paid;  draft|issued → void (no payments, re-auth)
```

Illegal moves → 409 `INVALID_TRANSITION` with the allowed targets. Every appointment move writes
`appointment_events` (append-only), which also feeds the wait-time analytics.

## Rules on the transitions

| Transition | Rule |
| --- | --- |
| cancel | patients only until `PATIENT_CANCEL_CUTOFF_HOURS` (2 h) before; staff any time; doctors their own |
| reschedule | one transaction: cancel + book; if the new time is taken nothing changes |
| check-in | from 2 h before the start until the end |
| no-show | from 15 minutes after the start; frees the slot for the waiting list |
| start encounter | booked doctor only, appointment checked in, **treatment consent** |
| finish encounter | treating doctor; no unsigned (draft) prescriptions remain; completes the appointment |
| prescribe | encounter in progress, treating doctor, treatment consent, formulary/unit/route/single-dose/daily-dose/allergy/duplicate checks |
| lab result | order in progress, accession **and** MRN match, accepted unit (converted), plausible value, flagged |
| verify result | doctor on the care team; patient is notified (no values in the message) |

## Waiting list

Patients join for a department (optionally a doctor) and date range (one open entry per department). When an
appointment is cancelled or a no-show frees a future slot, the worker offers it to the longest-waiting matching
patient who is free at that time, holds it for `WAITLIST_OFFER_MINUTES` and notifies them. Accepting books it
through the normal booking path (so conflicts are still impossible; if someone took it meanwhile the entry returns
to waiting). Expired offers move on to the next patient. The job is idempotent (a slot is never offered twice).

## Reminders and notifications

Hourly job: reminders 23–25 h before booked appointments (one per appointment, dedupe key). Confirmations,
cancellations, waiting-list offers, invoice and "result available" messages to patients; lab-result and critical
alerts (SMS) to the ordering doctor; break-glass alerts to administrators. Messages contain no clinical details.
