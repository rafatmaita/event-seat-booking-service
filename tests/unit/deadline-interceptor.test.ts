import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../apps/api/src/http/api-error.js';
import { REQUEST_BUDGET_MS, deadlineInterceptor } from '../../apps/api/src/http/deadline.interceptor.js';

// rxjs belongs to the API package, so it is resolved from there. Only the four pieces used here are typed.
interface Rx {
  NEVER: unknown;
  Observable: new (
    subscribe: (subscriber: { next(value: unknown): void; complete(): void; error(error: unknown): void }) => void,
  ) => unknown;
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

  // After the 503 nobody can answer any more, so a failure of the handler would vanish without a line (a deadlock, a bug).
  describe('a handler that fails after the budget', () => {
    const lines: { level: string; fields: Record<string, unknown>; message: string }[] = [];
    const log = Object.fromEntries(
      (['info', 'warn', 'error'] as const).map((level) => [
        level,
        (fields: Record<string, unknown>, message: string) => lines.push({ level, fields, message }),
      ]),
    );
    const context = { switchToHttp: () => ({ getRequest: () => ({ log }) }) } as never;
    const lateFailure = (error: unknown, afterMs = 60) =>
      new Observable((subscriber) => {
        const timer = setTimeout(() => subscriber.error(error), afterMs);
        return () => clearTimeout(timer);
      });
    const answerThenWait = async (error: unknown) => {
      lines.length = 0;
      const answer = await firstValueFrom(
        deadlineInterceptor(20).intercept(context, { handle: () => lateFailure(error) as never }),
      ).catch((caught: unknown) => caught);
      expect(answer).toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
      expect(lines, 'nothing is logged before the handler fails').toHaveLength(0);
      await new Promise((resolve) => setTimeout(resolve, 120));
    };

    it('is logged once, as an error, with the status of a plain failure', async () => {
      const failure = new Error('boom');
      await answerThenWait(failure);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        level: 'error',
        message: 'request failed after it was answered or the client left',
      });
      expect(lines[0]?.fields).toMatchObject({ err: failure, res: { statusCode: 500 } });
    });

    it('is logged once as an error when it is a deadlock, which is never a warning', async () => {
      await answerThenWait(Object.assign(new Error('deadlock detected'), { code: '40P01' }));
      expect(lines.map(({ level }) => level)).toEqual(['error']);
    });

    it('is logged once as a warning when it is a temporary database problem', async () => {
      await answerThenWait(Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNRESET' }));
      expect(lines.map(({ level }) => level)).toEqual(['warn']);
      expect(lines[0]?.fields).toMatchObject({ res: { statusCode: 503 } });
    });

    it('writes nothing when it only returns late', async () => {
      lines.length = 0;
      const late = new Observable((subscriber) => {
        setTimeout(() => {
          subscriber.next('late');
          subscriber.complete();
        }, 60);
      });
      await firstValueFrom(deadlineInterceptor(20).intercept(context, { handle: () => late as never })).catch(
        () => undefined,
      );
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(lines).toHaveLength(0);
    });
  });

  it('answers before Nginx gives up, which would take the instance out of rotation', () => {
    const conf = readFileSync(new URL('../../infrastructure/nginx/nginx.conf', import.meta.url), 'utf8');
    const readTimeoutMs = Number(/proxy_read_timeout (\d+)s/.exec(conf)?.[1]) * 1000;
    expect(readTimeoutMs).toBeGreaterThan(REQUEST_BUDGET_MS);
  });
});
