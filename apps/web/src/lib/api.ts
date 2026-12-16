import { ERROR_CODES } from '@booking/contracts';
import type {
  ConfirmResponse,
  ErrorCode,
  ErrorResponse,
  EventResponse,
  HoldResponse,
  MeResponse,
  SeatDto,
  Section,
  WaitlistEntryDto,
} from '@booking/contracts';
import type { ServerClock } from './server-clock';
import { encodeUserId } from './user-name';

/** The single event this page sells (SPEC section 9). */
export const EVENT_ID = 'summer-concert-2027';

export type ApiResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: ErrorCode | 'NETWORK'; retryAfterSeconds?: number; unavailable?: string[] };

interface CallOptions {
  signal?: AbortSignal;
  body?: unknown;
  /** Idempotency-Key: one per user action, reused only to retry that action. */
  key?: string;
}

/** A change that has not been answered by now counts as a network failure; the server may still have done it. */
const CHANGE_TIMEOUT_MS = 20_000;
const limited = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(CHANGE_TIMEOUT_MS)]);

const isErrorCode = (value: unknown): value is ErrorCode => ERROR_CODES.some((code) => code === value);

const isTimeout = (reason: unknown): boolean => reason instanceof DOMException && reason.name === 'TimeoutError';

async function failure(response: Response): Promise<ApiResult<never>> {
  let code: ErrorCode = response.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_ERROR';
  let unavailable: string[] | undefined;
  try {
    const body = (await response.json()) as Partial<ErrorResponse>;
    if (isErrorCode(body.error?.code)) code = body.error.code;
    unavailable = body.error?.unavailable ?? body.unavailable;
  } catch {
    // Not our JSON, for example a proxy error page: the status alone decides.
  }
  const retryAfter = Number(response.headers.get('retry-after'));
  return {
    ok: false,
    code,
    ...(retryAfter > 0 ? { retryAfterSeconds: retryAfter } : {}),
    ...(unavailable ? { unavailable } : {}),
  };
}

/** One method per endpoint. Every call is for one user; a new name means a new client. */
export function createApi(userName: string, clock?: ServerClock) {
  const userId = encodeUserId(userName);

  async function call<T>(method: string, path: string, options: CallOptions = {}): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { 'X-User-Id': userId };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.key !== undefined) headers['Idempotency-Key'] = options.key;
    try {
      const response = await fetch(`/api${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        cache: 'no-store',
        signal: options.signal,
      });
      clock?.observe(response.headers.get('date'), Date.now());
      if (!response.ok) return await failure(response);
      if (response.status === 204) return { ok: true, value: undefined as T };
      return { ok: true, value: (await response.json()) as T };
    } catch (error) {
      // The caller gave up (stop(), a new user): it must not treat this as an outage. A deadline that ran out
      // (AbortSignal.timeout) is the opposite: the server did not answer in time, which is a network failure.
      if (options.signal?.aborted && !isTimeout(options.signal.reason)) throw error;
      return { ok: false, code: 'NETWORK' };
    }
  }

  return {
    event: (signal?: AbortSignal) => call<EventResponse>('GET', `/events/${EVENT_ID}`, { signal }),
    seats: (signal?: AbortSignal) => call<SeatDto[]>('GET', `/events/${EVENT_ID}/seats`, { signal }),
    me: (signal?: AbortSignal) => call<MeResponse>('GET', '/me', { signal }),
    // `signal` ends when the user's board is left; the time limit is added to it. Without an answer in time the
    // call counts as a network failure, with the signal ended it throws.
    hold: (seatIds: string[], key: string, signal: AbortSignal) =>
      call<HoldResponse>('POST', `/events/${EVENT_ID}/holds`, { body: { seatIds }, key, signal: limited(signal) }),
    confirm: (holdId: string, key: string, signal: AbortSignal) =>
      call<ConfirmResponse>('POST', `/holds/${holdId}/confirm`, { key, signal: limited(signal) }),
    cancelHold: (holdId: string, signal: AbortSignal) =>
      call<void>('DELETE', `/holds/${holdId}`, { signal: limited(signal) }),
    joinWaitlist: (section: Section, count: number, signal: AbortSignal) =>
      call<WaitlistEntryDto>('POST', `/events/${EVENT_ID}/waitlist`, {
        body: { section, count },
        signal: limited(signal),
      }),
    leaveWaitlist: (entryId: string, signal: AbortSignal) =>
      call<void>('DELETE', `/waitlist/${entryId}`, { signal: limited(signal) }),
  };
}

export type Api = ReturnType<typeof createApi>;
