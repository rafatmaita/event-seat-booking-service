import { Controller, Get, Inject } from '@nestjs/common';
import type { MeResponse } from '@booking/contracts';
import { getMe } from '@booking/database';
import type { Database } from '@booking/database';
import { DATABASE } from '../database/database.module.js';
import { Context } from '../http/request-context.js';
import type { RequestContext } from '../http/request-context.js';

@Controller('me')
export class MeController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get()
  me(@Context() { userId }: RequestContext): Promise<MeResponse> {
    return getMe(this.db, userId);
  }
}
