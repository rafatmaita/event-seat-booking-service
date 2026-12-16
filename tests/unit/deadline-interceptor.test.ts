import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../apps/api/src/http/api-error.js';
import { REQUEST_BUDGET_MS, deadlineInterceptor } from '../../apps/api/src/http/deadline.interceptor.js';

// rxjs belongs to the API package, so it is resolved from there. Only the four pieces used here are typed.
interface Rx {
  NEVER: unknown;
  Observable: new (subscribe: (subscriber: { error(error: unknown): void }) => void) => unknown;
  firstValueFrom(source: unknown): Promise<unknown>;
  of(value: unknown): unknown;
}
const { NEVER, Observable, firstValueFrom, of } = createRequire(
  new URL('../../apps/api/package.json', import.meta.url),
)('rxjs') as Rx;

const run = (budgetMs: number, handler: unknown) =>
  firstValueFrom(deadlineInterceptor(budgetMs).intercept({} as never, { handle: () => handler as never }));

describe('request deadline', () => {
  it('turns a handler that is not done in time into a 503 SERVICE_UNAVAILABLE', async () => {
    const error = await run(20, NEVER).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
  });

  it('passes an answer that comes in time, and other errors, through unchanged', async () => {
    expect(await run(1000, of('done'))).toBe('done');
    const failure = new Error('boom');
    const failing = new Observable((subscriber) => subscriber.error(failure));
    expect(await run(1000, failing).catch((caught: unknown) => caught)).toBe(failure);
  });

  it('answers before Nginx gives up, which would take the instance out of rotation', () => {
    const conf = readFileSync(new URL('../../infrastructure/nginx/nginx.conf', import.meta.url), 'utf8');
    const readTimeoutMs = Number(/proxy_read_timeout (\d+)s/.exec(conf)?.[1]) * 1000;
    expect(readTimeoutMs).toBeGreaterThan(REQUEST_BUDGET_MS);
  });
});
