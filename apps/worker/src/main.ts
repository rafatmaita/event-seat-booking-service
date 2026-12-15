import { loadWorkerConfig, loggerOptions } from '@booking/config';
import { pino } from 'pino';
import { BEAT_EVERY_MS, HEARTBEAT_FILE, startHeartbeat } from './heartbeat.js';

const config = loadWorkerConfig(process.env);
const log = pino(loggerOptions(config.logLevel, config.instanceId));

// The relay and the consumers arrive in E01 and E02; until then the process only proves it is alive.
const heartbeat = startHeartbeat(HEARTBEAT_FILE);
const timer = setInterval(() => heartbeat.beat(), BEAT_EVERY_MS);

function stop(signal: string): void {
  log.info({ signal }, 'worker stopping');
  clearInterval(timer);
}
process.once('SIGTERM', () => stop('SIGTERM'));
process.once('SIGINT', () => stop('SIGINT'));
log.info('worker started');
