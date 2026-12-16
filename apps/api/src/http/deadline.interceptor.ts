import type { CallHandler, NestInterceptor } from '@nestjs/common';
import { Observable, TimeoutError } from 'rxjs';
import type { Request } from 'express';
import { ApiError } from './api-error.js';
import { logLateFailure, statusOfFailure } from './error.filter.js';

/**
 * One request may not take longer than this, whatever the waits inside it add up to. A request can wait 10 s for a
 * pool connection (the stored-answer lookup), 10 s again for the transaction's connection, and up to 20 s inside the
 * transaction (key lock plus event lock, each 10 s), so the sum can pass 40 s with every single wait within its limit.
 * Nginx gives up at 20 s, and a timeout there counts as a failure of the instance (it is taken out for 5 s), so the
 * application answers first, at 15 s. The work already started goes on and may still commit, as it does when Nginx
 * gives up; a keyed request can be repeated safely (SPEC section 7).
 */
export const REQUEST_BUDGET_MS = 15_000;

/**
 * Answers 503 when the handler is not done in time. What the handler returns later is dropped, but it is still
 * watched: a failure after the 503 (a deadlock, a bug) is logged once, because no other line would ever show it.
 */
export function deadlineInterceptor(budgetMs: number = REQUEST_BUDGET_MS): NestInterceptor {
  return {
    intercept: (context, next: CallHandler): Observable<unknown> =>
      new Observable((subscriber) => {
        let expired = false;
        const timer = setTimeout(() => {
          expired = true;
          subscriber.error(
            new ApiError(
              503,
              'SERVICE_UNAVAILABLE',
              'Service temporarily unavailable',
              {},
              { cause: new TimeoutError() },
            ),
          );
        }, budgetMs);
        const handler = next.handle().subscribe({
          next: (value) => {
            if (!expired) subscriber.next(value);
          },
          error: (error: unknown) => {
            if (!expired) {
              clearTimeout(timer);
              return subscriber.error(error);
            }
            const req = context.switchToHttp().getRequest<Request>();
            logLateFailure(req, error, statusOfFailure(error));
          },
          complete: () => {
            if (expired) return;
            clearTimeout(timer);
            subscriber.complete();
          },
        });
        // Once the deadline has answered, the handler keeps running on purpose, so that its failure can still be seen.
        return () => {
          clearTimeout(timer);
          if (!expired) handler.unsubscribe();
        };
      }),
  };
}
