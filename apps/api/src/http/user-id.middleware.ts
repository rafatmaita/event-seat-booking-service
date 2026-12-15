import { parseUserId } from '@booking/contracts';
import type { NextFunction, Request, Response } from 'express';
import { ApiError, sendError } from './api-error.js';
import { requestIdOf, setContext } from './request-context.js';

// Container health checks and a browser opening the documentation cannot send the header (SPEC section 6).
const OPEN_PATH = /^\/(health|docs-json|docs(\/.*)?)$/;

/** Plain Express middleware, so it also covers paths that have no route (404 needs a valid user too). */
export function requireUserId(req: Request, res: Response, next: NextFunction): void {
  if (OPEN_PATH.test(req.path)) return next();
  const header = req.headers['x-user-id'];
  const userId = typeof header === 'string' ? parseUserId(header) : null;
  if (userId === null) {
    sendError(res, new ApiError(400, 'INVALID_REQUEST', 'X-User-Id is required and must be 1 to 50 characters'));
    return;
  }
  setContext(req, { userId, requestId: requestIdOf(req) });
  next();
}
