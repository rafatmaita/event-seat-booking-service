import { Body, Controller, Delete, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import { joinWaitlist, leaveWaitlist } from '@booking/booking-core';
import type { InTransaction, WaitlistView } from '@booking/booking-core';
import { parseWaitlistBody } from '@booking/contracts';
import type { Response } from 'express';
import { IN_TRANSACTION } from '../database/database.module.js';
import { ApiError } from '../http/api-error.js';
import { Context } from '../http/request-context.js';
import type { RequestContext } from '../http/request-context.js';
import { toResponse } from '../holds/responses.js';

@Controller()
export class WaitlistController {
  constructor(@Inject(IN_TRANSACTION) private readonly inTransaction: InTransaction) {}

  @Post('events/:eventId/waitlist')
  async join(
    @Param('eventId') eventId: string,
    @Body() body: unknown,
    @Context() { userId }: RequestContext,
    @Res() res: Response,
  ): Promise<void> {
    const parsed = parseWaitlistBody(body);
    if (parsed === null) {
      throw new ApiError(400, 'INVALID_REQUEST', 'section must be A to E and count a whole number from 1 to 6');
    }
    const answer = await this.inTransaction(async (tx) =>
      toResponse(await joinWaitlist(tx, { eventId, userId, ...parsed }), (entry: WaitlistView) => ({
        status: 201,
        body: entry,
      })),
    );
    res.status(answer.status).type('application/json').send(answer.body);
  }

  @Delete('waitlist/:entryId')
  @HttpCode(204)
  async leave(
    @Param('entryId') entryId: string,
    @Context() { userId }: RequestContext,
    @Res() res: Response,
  ): Promise<void> {
    const answer = await this.inTransaction(async (tx) =>
      toResponse(await leaveWaitlist(tx, { entryId, userId }), () => ({ status: 204, body: '' })),
    );
    if (answer.status === 204) res.status(204).end();
    else res.status(answer.status).type('application/json').send(answer.body);
  }
}
