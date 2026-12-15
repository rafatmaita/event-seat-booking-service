import { Controller, Get, Inject, Param } from '@nestjs/common';
import type { EventResponse, SeatDto } from '@booking/contracts';
import { getEvent, getSeatMap } from '@booking/database';
import type { Database } from '@booking/database';
import { DATABASE } from '../database/database.module.js';
import { ApiError } from '../http/api-error.js';
import { Context } from '../http/request-context.js';
import type { RequestContext } from '../http/request-context.js';

const notFound = () => new ApiError(404, 'EVENT_NOT_FOUND', 'Event not found');

@Controller('events')
export class EventsController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get(':eventId')
  async event(@Param('eventId') eventId: string): Promise<EventResponse> {
    return (await getEvent(this.db, eventId)) ?? Promise.reject(notFound());
  }

  @Get(':eventId/seats')
  async seats(@Param('eventId') eventId: string, @Context() { userId }: RequestContext): Promise<SeatDto[]> {
    return (await getSeatMap(this.db, eventId, userId)) ?? Promise.reject(notFound());
  }
}
