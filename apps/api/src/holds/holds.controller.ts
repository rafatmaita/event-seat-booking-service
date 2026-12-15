import { Body, Controller, Inject, Param, Post, Res } from '@nestjs/common';
import { createHold } from '@booking/booking-core';
import type { InTransaction } from '@booking/booking-core';
import { parseHoldBody } from '@booking/contracts';
import type { Response } from 'express';
import { IN_TRANSACTION } from '../database/database.module.js';
import { ApiError } from '../http/api-error.js';
import { Context } from '../http/request-context.js';
import type { RequestContext } from '../http/request-context.js';
import { holdCreated, toResponse } from './responses.js';

@Controller('events')
export class HoldsController {
  constructor(@Inject(IN_TRANSACTION) private readonly inTransaction: InTransaction) {}

  @Post(':eventId/holds')
  async create(
    @Param('eventId') eventId: string,
    @Body() body: unknown,
    @Context() { userId, requestId }: RequestContext,
    @Res() res: Response,
  ): Promise<void> {
    const seatIds = parseHoldBody(body);
    if (seatIds === null)
      throw new ApiError(400, 'INVALID_REQUEST', 'seatIds must list 1 to 6 different valid seat ids');
    const result = await this.inTransaction((tx) =>
      createHold(tx, { eventId, userId, seatIds, correlationId: requestId }),
    );
    const { status, body: text } = toResponse(result, holdCreated);
    res.status(status).type('application/json').send(text);
  }
}
