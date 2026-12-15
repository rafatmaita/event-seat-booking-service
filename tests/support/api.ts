import { randomUUID } from 'node:crypto';
import { env } from './env.js';

export interface ApiResponse<T = any> {
  status: number;
  /** Exact response text, for byte-for-byte replay checks. */
  text: string;
  body: T;
  headers: Headers;
  instance: string | null;
}

/** A user no other test has used, so rate limits and holds never leak between tests. */
export const newUser = (label = 'user') => `${label}-${randomUUID().slice(0, 12)}`;

export async function request(
  method: string,
  path: string,
  options: { user?: string; body?: unknown; key?: string; headers?: Record<string, string> } = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...options.headers };
  // HTTP headers carry bytes: send the UTF-8 bytes so that Arabic names work (SPEC §6).
  if (options.user !== undefined) headers['X-User-Id'] = Buffer.from(options.user, 'utf8').toString('latin1');
  if (options.key !== undefined) headers['Idempotency-Key'] = options.key;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(env.gatewayUrl + path, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  const isJson = response.headers.get('content-type')?.includes('json') ?? false;
  return {
    status: response.status,
    text,
    body: isJson && text ? JSON.parse(text) : undefined,
    headers: response.headers,
    instance: response.headers.get('x-instance-id'),
  };
}

export const hold = (eventId: string, user: string, seatIds: string[], key?: string) =>
  request('POST', `/events/${eventId}/holds`, { user, body: { seatIds }, key });
export const confirm = (holdId: string, user: string, key?: string) =>
  request('POST', `/holds/${holdId}/confirm`, { user, key });
export const cancel = (holdId: string, user: string) => request('DELETE', `/holds/${holdId}`, { user });
export const joinWaitlist = (eventId: string, user: string, section: string, count: number) =>
  request('POST', `/events/${eventId}/waitlist`, { user, body: { section, count } });
export const leaveWaitlist = (entryId: string, user: string) => request('DELETE', `/waitlist/${entryId}`, { user });
export const me = (user: string) => request('GET', '/me', { user });
export const seatMap = (eventId: string, user: string) => request('GET', `/events/${eventId}/seats`, { user });

/** Hold seats and fail loudly if that did not work, for use in test setup. */
export async function mustHold(eventId: string, user: string, seatIds: string[]): Promise<string> {
  const response = await hold(eventId, user, seatIds);
  if (response.status !== 201) throw new Error(`setup hold failed: ${response.status} ${response.text}`);
  return response.body.holdId;
}
