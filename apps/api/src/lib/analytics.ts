/** Client for the Python analytics service. Short timeout, bounded retries (every endpoint is a pure computation, so retrying is safe). */
import { env } from '../config/env.js';
import { AppError } from './errors.js';
import { fetchWithRetry } from './http-client.js';
import { signServiceToken } from './service-token.js';

export async function callAnalytics<T>(path: string, body: unknown, subject: string, requestId?: string): Promise<T> {
  try {
    const res = await fetchWithRetry(
      `${env.ANALYTICS_URL}${path}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${await signServiceToken(subject)}`,
          ...(requestId ? { 'X-Request-Id': requestId } : {}),
        },
        body: JSON.stringify(body),
      },
      { timeoutMs: 8_000, retries: 2, baseDelayMs: 150 },
    );
    return ((await res.json()) as { data: T }).data;
  } catch {
    throw new AppError(503, 'ANALYTICS_UNAVAILABLE', 'The analytics service is unavailable. Try again shortly; no data was changed.');
  }
}
