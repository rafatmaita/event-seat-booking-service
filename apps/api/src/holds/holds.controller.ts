import { Body, Controller, Delete, Headers, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import { cancelHold, confirmHold, createHold, fingerprint, runIdempotent } from '@booking/booking-core';
import type { IdempotentRequest, InTransaction, StoredResponse } from '@booking/booking-core';
import { canonicalUuid, isValidIdempotencyKey, parseHoldBody } from '@booking/contracts';
import { findStoredResponse } from '@booking/database';
import type { Database } from '@booking/database';
import type { Response } from 'express';
import { DATABASE, IN_TRANSACTION } from '../database/database.module.js';
import { ApiError } from '../http/api-error.js';
import { HoldRateLimiter, RateLimiterUnavailable } from '../rate-limit/hold-rate-limiter.js';
import { Context } from '../http/request-context.js';
import type { RequestContext } from '../http/request-context.js';
import { holdConfirmed, holdCreated, toResponse } from './responses.js';

const INVALID_SEATS = 'seatIds must list 1 to 6 different valid seat ids';

@Controller()
export class HoldsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(IN_TRANSACTION) private readonly inTransaction: InTransaction,
    @Inject(HoldRateLimiter) private readonly limiter: HoldRateLimiter,
  ) {}

  @Post('events/:eventId/holds')
  async create(
    @Param('eventId') eventId: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Context() { userId, requestId }: RequestContext,
    @Res() res: Response,
  ): Promise<void> {
    if (key !== undefined && !isValidIdempotencyKey(key)) {
      throw new ApiError(400, 'INVALID_REQUEST', 'Idempotency-Key must be 1 to 255 printable ASCII characters');
    }
    // The fingerprint covers any body that parsed, valid or not: a 400 is a stored first response too (SPEC 7.1).
    const request: IdempotentRequest | null =
      key === undefined ? null : { userId, key, fingerprint: fingerprint('hold.create', eventId, body) };

    // SPEC 7.3 step 2: a live record is answered before anything else, and costs nothing.
    if (request) {
      const earlier = await findStoredResponse(this.db, request);
      if (earlier.found) return send(res, earlier.matches ? earlier.response : 'key-reused');
    }

    // Step 3. A 429 is never stored: that request did not start, so the same key works after the wait (SPEC 7.3).
    await this.takeSlot(userId, key, requestId);

    const seatIds = parseHoldBody(body);
    if (request === null && seatIds === null) throw new ApiError(400, 'INVALID_REQUEST', INVALID_SEATS);
    const stored = await runIdempotent(this.inTransaction, request, async (tx) => {
      if (seatIds === null)
        return toResponse({ ok: false, code: 'INVALID_REQUEST', message: INVALID_SEATS }, holdCreated);
      return toResponse(await createHold(tx, { eventId, userId, seatIds, correlationId: requestId }), holdCreated);
    });
    send(res, stored);
  }

  private async takeSlot(userId: string, key: string | undefined, requestId: string): Promise<void> {
    try {
      const decision = await this.limiter.takeSlot(userId, key, requestId);
      if (decision.allowed) return;
      throw new ApiError(429, 'RATE_LIMITED', 'Too many hold requests, try again later', {
        retryAfterSeconds: decision.retryAfterSeconds,
      });
    } catch (error) {
      if (error instanceof RateLimiterUnavailable) {
        throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable');
      }
      throw error;
    }
  }

  @Post('holds/:holdId/confirm')
  async confirm(
    @Param('holdId') holdId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Context() { userId, requestId }: RequestContext,
    @Res() res: Response,
  ): Promise<void> {
    if (key !== undefined && !isValidIdempotencyKey(key)) {
      throw new ApiError(400, 'INVALID_REQUEST', 'Idempotency-Key must be 1 to 255 printable ASCII characters');
    }
    // The endpoint takes no body, so the fingerprint covers none.
    const request: IdempotentRequest | null =
      key === undefined
        ? null
        : { userId, key, fingerprint: fingerprint('hold.confirm', canonicalUuid(holdId) ?? holdId, undefined) };
    const stored = await runIdempotent(this.inTransaction, request, async (tx) =>
      toResponse(await confirmHold(tx, { holdId, userId, correlationId: requestId }), holdConfirmed),
    );
    send(res, stored);
  }

  @Delete('holds/:holdId')
  @HttpCode(204)
  async cancel(
    @Param('holdId') holdId: string,
    @Context() { userId, requestId }: RequestContext,
    @Res() res: Response,
  ): Promise<void> {
    const stored = await this.inTransaction(async (tx) =>
      toResponse(await cancelHold(tx, { holdId, userId, correlationId: requestId }), () => ({ status: 204, body: '' })),
    );
    if (stored.status === 204) res.status(204).end();
    else send(res, stored);
  }
}

function send(res: Response, answer: StoredResponse | 'key-reused'): void {
  if (answer === 'key-reused') {
    throw new ApiError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with a different request');
  }
  res.status(answer.status).type('application/json').send(answer.body);
}
