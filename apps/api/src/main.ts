import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { config } from './config.js';
import { responseHeaders } from './http/request-context.js';
import { requireUserId } from './http/user-id.middleware.js';

const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true, bodyParser: false });
app.useLogger(app.get(Logger));
// Registered before the body parser, so a request without a user is refused before its body is read.
app.use(responseHeaders, requireUserId);
// strict: false lets a body of `null` or `3` reach validation, which answers 400 in the standard shape.
app.useBodyParser('json', { strict: false });
app.disable('x-powered-by');
app.enableShutdownHooks();
await app.listen(config.port, '0.0.0.0');

// Longer than Nginx's 60 s upstream keep-alive, or Nginx can send a request on a connection that was just closed.
const server = app.getHttpServer();
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
