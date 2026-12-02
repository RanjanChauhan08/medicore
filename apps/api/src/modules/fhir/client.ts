/** Minimal FHIR REST client: hard timeout, bounded retries for idempotent calls only (GET and conditional PUT). */
import { env } from '../../config/env.js';
import { fetchWithRetry, HttpError } from '../../lib/http-client.js';

export class FhirError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'FhirError';
  }
}

export async function fhirRequest<T = Record<string, unknown>>(
  method: 'GET' | 'PUT',
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T; etag: string | null }> {
  try {
    const res = await fetchWithRetry(
      `${env.FHIR_BASE_URL}${path}`,
      {
        method,
        headers: { Accept: 'application/fhir+json', ...(body ? { 'Content-Type': 'application/fhir+json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      },
      { timeoutMs: env.FHIR_TIMEOUT_MS, retries: 2, baseDelayMs: 200 },
    );
    return { status: res.status, body: (await res.json()) as T, etag: res.headers.get('etag') };
  } catch (err) {
    if (err instanceof HttpError)
      throw new FhirError(err.status, `FHIR server returned ${err.status}`, err.status >= 500 || err.status === 429);
    throw new FhirError(0, `FHIR server unreachable: ${(err as Error).name === 'TimeoutError' ? 'timeout' : 'network error'}`, true);
  }
}
