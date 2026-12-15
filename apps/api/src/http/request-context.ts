import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createParamDecorator } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';

export interface RequestContext {
  userId: string;
  requestId: string;
}

const requestIds = new WeakMap<object, string>();
const contexts = new WeakMap<object, RequestContext>();

/** The gateway's id when it is well formed, otherwise a new one. The same id is used by the logger and the headers. */
export function requestIdOf(req: IncomingMessage): string {
  let id = requestIds.get(req);
  if (id === undefined) {
    const sent = req.headers['x-request-id'];
    id = typeof sent === 'string' && /^[\w-]{1,128}$/.test(sent) ? sent : randomUUID();
    requestIds.set(req, id);
  }
  return id;
}

export function setContext(req: Request, context: RequestContext): void {
  contexts.set(req, context);
}

/** Headers every answer carries, including errors and unknown paths (SPEC section 6). */
export function responseHeaders(req: Request, res: Response, next: NextFunction): void {
  res.set({
    'X-Instance-Id': config.instanceId,
    'X-Request-Id': requestIdOf(req),
    'Cache-Control': 'no-store',
  });
  next();
}

/** Controllers read the caller with `@Context()`. */
export const Context = createParamDecorator((_data: unknown, host: ExecutionContext): RequestContext => {
  const context = contexts.get(host.switchToHttp().getRequest<Request>());
  if (!context) throw new Error('no request context: the identity middleware did not run');
  return context;
});
