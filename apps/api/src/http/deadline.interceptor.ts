import type { CallHandler, NestInterceptor } from '@nestjs/common';
import { TimeoutError, catchError, throwError, timeout } from 'rxjs';
import type { Observable } from 'rxjs';
import { ApiError } from './api-error.js';

/**
 * One request may not take longer than this, whatever the waits inside it add up to. A request can wait 10 s for a
 * pool connection (the stored-answer lookup), 10 s again for the transaction's connection, and up to 20 s inside the
 * transaction (key lock plus event lock, each 10 s), so the sum can pass 40 s with every single wait within its limit.
 * Nginx gives up at 20 s, and a timeout there counts as a failure of the instance (it is taken out for 5 s), so the
 * application answers first, at 15 s. The work already started goes on and may still commit, as it does when Nginx
 * gives up; a keyed request can be repeated safely (SPEC section 7).
 */
export const REQUEST_BUDGET_MS = 15_000;

/** Answers 503 when the handler is not done in time. What the handler returns later is dropped. */
export function deadlineInterceptor(budgetMs: number = REQUEST_BUDGET_MS): NestInterceptor {
  return {
    intercept: (_context, next: CallHandler): Observable<unknown> =>
      next.handle().pipe(
        timeout(budgetMs),
        catchError((error: unknown) =>
          throwError(() =>
            error instanceof TimeoutError
              ? new ApiError(503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable', {}, { cause: error })
              : error,
          ),
        ),
      ),
  };
}
