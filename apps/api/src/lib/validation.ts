import { z } from 'zod';
import { isValidZone } from './schedule.js';

export const uuid = z.string().uuid('Invalid identifier.');
export const idParams = z.object({ id: uuid });
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD.');
/** Instants must carry an offset (Z or +05:30) so the server never guesses a time zone. */
export const instant = z.string().datetime({ offset: true, message: 'Use an ISO 8601 date-time with a time zone offset.' });
export const timezone = z.string().max(64).refine(isValidZone, 'Unknown time zone.');
export const phone = z
  .string()
  .trim()
  .regex(/^\+[0-9]{8,15}$/, 'Use international format, e.g. +919800000000.');
export const shortText = (max: number) => z.string().trim().min(1).max(max);
export const reason = z.string().trim().min(3, 'Give a reason.').max(200);
