import { AppError } from './errors.js';

/**
 * Explicit state machines for the clinical workflow. Every status change goes through assertTransition,
 * and the UPDATE also matches on the old status, so two concurrent requests cannot both move a record.
 */
export const APPOINTMENT = {
  booked: ['checked_in', 'cancelled', 'no_show'],
  checked_in: ['in_progress', 'cancelled', 'no_show'],
  in_progress: ['completed'],
  completed: [],
  cancelled: [],
  no_show: [],
} as const;

export const ENCOUNTER = {
  planned: ['in_progress', 'cancelled'],
  in_progress: ['finished', 'cancelled'],
  finished: [],
  cancelled: [],
} as const;

export const PRESCRIPTION = {
  draft: ['active', 'cancelled'],
  active: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
} as const;

export const LAB_ORDER = {
  ordered: ['collected', 'cancelled'],
  collected: ['in_progress', 'cancelled'],
  in_progress: ['resulted'],
  resulted: ['verified', 'resulted'], // resulted -> resulted is an amendment before verification
  verified: ['resulted'], // an amendment after verification sends it back for re-verification
  cancelled: [],
} as const;

export const INVOICE = {
  draft: ['issued', 'void'],
  issued: ['paid', 'void'],
  paid: [],
  void: [],
} as const;

type Machine = Record<string, readonly string[]>;

export function canTransition(machine: Machine, from: string, to: string): boolean {
  return (machine[from] ?? []).includes(to);
}

export function assertTransition(machine: Machine, entity: string, from: string, to: string) {
  if (!canTransition(machine, from, to))
    throw new AppError(
      409,
      'INVALID_TRANSITION',
      `This ${entity} is ${from.replace(/_/g, ' ')} and cannot be moved to ${to.replace(/_/g, ' ')}.`,
      {
        from,
        to,
        allowed: machine[from] ?? [],
      },
    );
}

/** Optimistic concurrency: If-Match: "<version>" must match the stored version when given. */
export function assertVersion(ifMatch: string | undefined, current: number) {
  if (ifMatch === undefined) return;
  const wanted = Number(ifMatch.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(wanted) || wanted !== current)
    throw new AppError(412, 'VERSION_MISMATCH', 'This record was changed by someone else. Reload it and try again.', {
      currentVersion: current,
    });
}
