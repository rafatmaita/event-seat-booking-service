import { ERROR_CODES } from '@booking/contracts';
import type { ErrorCode } from '@booking/contracts';
import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { OpenAPIObject } from '@nestjs/swagger';
import { STATUS } from './http/to-response.js';

type Method = 'get' | 'post' | 'delete';
interface Operation {
  method: Method;
  path: string;
  summary: string;
  /** Status and the schema of the body, if there is one. */
  success: [status: number, schema?: object];
  /** The codes of SPEC section 6 this endpoint answers itself. The ones every endpoint can give are added below. */
  errors: ErrorCode[];
  requestBody?: string;
  idempotencyKey?: boolean;
  /** Health needs no user. */
  open?: boolean;
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const text = (description: string) => ({ type: 'string', description });
const array = (items: object) => ({ type: 'array', items });
const object = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
});
const seatIds = array({ type: 'string', example: 'A-1-1' });
const section = { type: 'string', enum: ['A', 'B', 'C', 'D', 'E'] };

const schemas = {
  ErrorResponse: object(
    {
      error: object(
        {
          code: { type: 'string', enum: [...ERROR_CODES] },
          message: { type: 'string' },
          unavailable: array({ type: 'string' }),
        },
        ['code', 'message'],
      ),
      unavailable: {
        ...array({ type: 'string' }),
        description: 'Only with SEAT_UNAVAILABLE: the same list as error.unavailable.',
      },
    },
    ['error'],
  ),
  Event: object({
    id: { type: 'string', example: 'summer-concert-2027' },
    name: { type: 'string' },
    startsAt: text('UTC, ISO 8601'),
    timezone: { type: 'string', example: 'Asia/Amman' },
    sections: array(section),
  }),
  Seat: object({
    seatId: { type: 'string', example: 'A-1-1' },
    section,
    row: { type: 'integer' },
    number: { type: 'integer' },
    status: { type: 'string', enum: ['free', 'held', 'booked', 'mine'] },
  }),
  HoldRequest: object({ seatIds: { ...seatIds, minItems: 1, maxItems: 6 } }),
  Hold: object({
    holdId: { type: 'string', format: 'uuid' },
    seatIds,
    status: { type: 'string', enum: ['active'] },
    expiresAt: text('UTC'),
  }),
  Booking: object({ bookingId: { type: 'string', format: 'uuid' }, seatIds }),
  WaitlistRequest: object({ section, count: { type: 'integer', minimum: 1, maximum: 6 } }),
  WaitlistEntry: object({
    entryId: { type: 'string', format: 'uuid' },
    section,
    count: { type: 'integer' },
    status: { type: 'string', enum: ['waiting', 'offered'] },
    position: { type: ['integer', 'null'] },
  }),
  Me: object({
    activeHold: {
      oneOf: [
        object({
          holdId: { type: 'string' },
          seatIds,
          expiresAt: { type: 'string' },
          fromWaitlist: { type: 'boolean' },
        }),
        { type: 'null' },
      ],
    },
    bookings: array(object({ bookingId: { type: 'string' }, seatIds, confirmedAt: { type: 'string' } })),
    waitlist: array(ref('WaitlistEntry')),
  }),
  Health: object({
    status: { type: 'string', enum: ['ok', 'degraded'] },
    database: { type: 'string', enum: ['up', 'down'] },
    redis: { type: 'string', enum: ['up', 'down'] },
  }),
};

const operations: Operation[] = [
  {
    method: 'get',
    path: '/events/{eventId}',
    summary: 'The event',
    success: [200, ref('Event')],
    errors: ['EVENT_NOT_FOUND'],
  },
  {
    method: 'get',
    path: '/events/{eventId}/seats',
    summary: 'The 500 seats, ordered by section, row and number; your own held seats show as "mine"',
    success: [200, array(ref('Seat'))],
    errors: ['EVENT_NOT_FOUND'],
  },
  {
    method: 'post',
    path: '/events/{eventId}/holds',
    summary: 'Hold 1 to 6 seats for 10 minutes',
    success: [201, ref('Hold')],
    errors: [
      'INVALID_REQUEST',
      'EVENT_NOT_FOUND',
      'SEAT_UNAVAILABLE',
      'ACTIVE_HOLD_EXISTS',
      'PAYLOAD_TOO_LARGE',
      'IDEMPOTENCY_KEY_REUSED',
      'RATE_LIMITED',
    ],
    requestBody: 'HoldRequest',
    idempotencyKey: true,
  },
  {
    method: 'post',
    path: '/holds/{holdId}/confirm',
    summary: 'Confirm a hold',
    success: [200, ref('Booking')],
    errors: ['HOLD_NOT_FOUND', 'HOLD_EXPIRED', 'HOLD_NOT_ACTIVE', 'IDEMPOTENCY_KEY_REUSED'],
    idempotencyKey: true,
  },
  {
    method: 'delete',
    path: '/holds/{holdId}',
    summary: 'Cancel a hold',
    success: [204],
    errors: ['HOLD_NOT_FOUND', 'HOLD_NOT_ACTIVE'],
  },
  {
    method: 'post',
    path: '/events/{eventId}/waitlist',
    summary: 'Wait for 1 to 6 seats together in a section',
    success: [201, ref('WaitlistEntry')],
    errors: ['INVALID_REQUEST', 'EVENT_NOT_FOUND', 'ALREADY_ON_WAITLIST', 'PAYLOAD_TOO_LARGE'],
    requestBody: 'WaitlistRequest',
  },
  {
    method: 'delete',
    path: '/waitlist/{entryId}',
    summary: 'Leave the waitlist (your own cancelled or offered entry is also 204 and changes nothing)',
    success: [204],
    errors: ['WAITLIST_ENTRY_NOT_FOUND'],
  },
  {
    method: 'get',
    path: '/me',
    summary: 'Your active hold, bookings and waitlist entries, across all events',
    success: [200, ref('Me')],
    errors: [],
  },
  {
    method: 'get',
    path: '/health',
    summary: 'Liveness and dependencies; always 200 while the process runs',
    success: [200, ref('Health')],
    errors: [],
    open: true,
  },
];

/** Any endpoint can fail like this (SPEC section 6). Health answers none of the identity errors. */
const EVERYWHERE: ErrorCode[] = ['INVALID_REQUEST', 'INTERNAL_ERROR', 'SERVICE_UNAVAILABLE'];

function errorResponses(operation: Operation): Record<string, object> {
  const codes = [...new Set([...operation.errors, ...(operation.open ? [] : EVERYWHERE)])];
  const byStatus = new Map<number, ErrorCode[]>();
  for (const code of codes) byStatus.set(STATUS[code], [...(byStatus.get(STATUS[code]) ?? []), code]);
  return Object.fromEntries(
    [...byStatus]
      .sort(([a], [b]) => a - b)
      .map(([status, list]) => [
        String(status),
        {
          description: `Error code: ${list.join(', ')}`,
          content: { 'application/json': { schema: ref('ErrorResponse') } },
          ...(status === 429
            ? { headers: { 'Retry-After': { description: 'Seconds to wait', schema: { type: 'integer' } } } }
            : {}),
        },
      ]),
  );
}

function describe(operation: Operation): object {
  const [status, schema] = operation.success;
  const idParameters = [...operation.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
    name,
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
  return {
    summary: operation.summary,
    parameters: [
      ...idParameters,
      ...(operation.idempotencyKey
        ? [
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: false,
              schema: { type: 'string', minLength: 1, maxLength: 255 },
            },
          ]
        : []),
    ],
    ...(operation.requestBody
      ? { requestBody: { required: true, content: { 'application/json': { schema: ref(operation.requestBody) } } } }
      : {}),
    ...(operation.open ? { security: [] } : {}),
    responses: {
      [String(status)]: {
        description: status === 204 ? 'Done, no body' : 'Success',
        ...(schema ? { content: { 'application/json': { schema } } } : {}),
      },
      ...errorResponses(operation),
    },
  };
}

/** The OpenAPI document, written from SPEC section 6: the controllers answer with raw responses, so it is not generated. */
export function buildOpenApiDocument(): OpenAPIObject {
  const base = new DocumentBuilder()
    .setTitle('Event seat booking API')
    .setDescription(
      'Every request except /health and /docs needs an X-User-Id header (1 to 50 characters). Errors always have the shape {"error": {"code", "message"}}. Bodies are JSON, 16 KB at most.',
    )
    .setVersion('1.0')
    .setOpenAPIVersion('3.1.0')
    .addApiKey({ type: 'apiKey', in: 'header', name: 'X-User-Id' }, 'X-User-Id')
    .addSecurityRequirements('X-User-Id')
    .build();
  const paths: Record<string, Record<string, object>> = {};
  for (const operation of operations) (paths[operation.path] ??= {})[operation.method] = describe(operation);
  return { ...base, paths, components: { ...base.components, schemas } };
}

export function serveDocs(app: INestApplication): void {
  // JSON only; the UI is at /docs and the document at /docs-json. Both are open, see requireUserId.
  SwaggerModule.setup('docs', app, buildOpenApiDocument(), { raw: ['json'] });
}
