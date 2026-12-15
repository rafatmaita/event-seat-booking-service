import type { NextFunction, Request, Response } from 'express';
import { ApiError, sendError } from './api-error.js';

/** SPEC section 6. Nginx's own limit (64k) is higher, so the application answers first for 16 to 64 KB. */
export const BODY_LIMIT = '16kb';

const hasBody = (req: Request): boolean =>
  req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;

/**
 * A body that is not JSON is refused before any controller runs. SPEC section 6 defines no 415, so it is the usual
 * 400. Without this a keyed request would store a 400 for a body nobody could read, which SPEC 7.1 rules out.
 */
export function requireJsonBody(req: Request, res: Response, next: NextFunction): void {
  if (hasBody(req) && !req.is('application/json')) {
    sendError(res, new ApiError(400, 'INVALID_REQUEST', 'The body must be JSON (Content-Type: application/json)'));
    return;
  }
  next();
}

/** What body-parser throws: an Error with a numeric `status` and a string `type` such as `entity.too.large`. */
export function bodyParserStatus(error: unknown): number | null {
  if (!(error instanceof Error)) return null;
  const { status, type } = error as { status?: unknown; type?: unknown };
  return typeof status === 'number' && typeof type === 'string' && status >= 400 && status < 500 ? status : null;
}
