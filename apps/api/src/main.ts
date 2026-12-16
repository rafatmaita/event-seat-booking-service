import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { loggerOptions } from '@booking/config';
import { Logger } from 'nestjs-pino';
import { pino } from 'pino';
import { AppModule } from './app.module.js';
import { config } from './config.js';
import { BODY_LIMIT, requireJsonBody } from './http/body.js';
import { answerClientError } from './http/client-error.js';
import { requestIdOf, responseHeaders } from './http/request-context.js';
import { requireUserId } from './http/user-id.middleware.js';
import { createHttpLogger } from './logging.js';
import { serveDocs } from './openapi.js';

const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true, bodyParser: false });
app.useLogger(app.get(Logger));
// The logger comes first, so that requests refused by the next ones are logged too (nestjs-pino reuses it).
// A request without a user, or with a body that is not JSON, is refused before its body is read.
app.use(createHttpLogger({ level: config.logLevel, instanceId: config.instanceId, requestId: requestIdOf }));
app.use(responseHeaders, requireUserId, requireJsonBody);
// strict: false lets a body of `null` or `3` reach validation, which answers 400 in the standard shape.
app.useBodyParser('json', { strict: false, limit: BODY_LIMIT });
serveDocs(app);
app.disable('x-powered-by');
app.enableShutdownHooks();
await app.listen(config.port, '0.0.0.0');

// Longer than Nginx's 60 s upstream keep-alive, or Nginx can send a request on a connection that was just closed.
const server = app.getHttpServer();
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
// One line per client error (a refused request or a socket error such as a reset): the id, the parser's error code and whether a 400 was sent. Never header contents.
const refusals = pino(loggerOptions(config.logLevel, config.instanceId));
server.on('clientError', (error: NodeJS.ErrnoException, socket) =>
  answerClientError(socket, config.instanceId, ({ requestId, answered }) =>
    refusals.warn(
      { req: { id: requestId }, code: error.code, answered },
      'connection error, or request refused before it was complete',
    ),
  ),
);
