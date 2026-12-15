export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
const LOG_LEVELS: readonly LogLevel[] = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];

export interface ApiConfig {
  port: number;
  instanceId: string;
  databaseUrl: string;
  redisUrl: string;
  databasePoolSize: number;
  logLevel: LogLevel;
}

export interface WorkerConfig {
  instanceId: string;
  databaseUrl: string;
  amqpUrl: string;
  databasePoolSize: number;
  prefetch: number;
  logLevel: LogLevel;
}

type Env = Record<string, string | undefined>;

// Defaults are for local use only (docs/INFRASTRUCTURE.md section 3).
const DEFAULT_DATABASE_URL = 'postgres://booking:booking@postgres:5432/booking';
const DEFAULT_REDIS_URL = 'redis://redis:6379';
const DEFAULT_AMQP_URL = 'amqp://booking:booking@rabbitmq:5672?heartbeat=15';

export function loadApiConfig(env: Env): ApiConfig {
  return {
    port: integer(env, 'PORT', 4000, 1, 65535),
    instanceId: text(env, 'INSTANCE_ID', 'api-1'),
    databaseUrl: url(env, 'DATABASE_URL', DEFAULT_DATABASE_URL, ['postgres:', 'postgresql:']),
    redisUrl: url(env, 'REDIS_URL', DEFAULT_REDIS_URL, ['redis:', 'rediss:']),
    databasePoolSize: integer(env, 'DB_POOL_MAX', 10, 1, 100),
    logLevel: logLevel(env),
  };
}

export function loadWorkerConfig(env: Env): WorkerConfig {
  return {
    instanceId: text(env, 'INSTANCE_ID', 'worker-1'),
    databaseUrl: url(env, 'DATABASE_URL', DEFAULT_DATABASE_URL, ['postgres:', 'postgresql:']),
    amqpUrl: url(env, 'AMQP_URL', DEFAULT_AMQP_URL, ['amqp:', 'amqps:']),
    databasePoolSize: integer(env, 'DB_POOL_MAX', 8, 1, 100),
    prefetch: integer(env, 'WORKER_PREFETCH', 3, 1, 100),
    logLevel: logLevel(env),
  };
}

/** An unset or empty variable takes its default. */
function raw(env: Env, name: string): string | undefined {
  const value = env[name];
  return value === undefined || value === '' ? undefined : value;
}

function text(env: Env, name: string, fallback: string): string {
  return raw(env, name) ?? fallback;
}

function integer(env: Env, name: string, fallback: number, min: number, max: number): number {
  const value = raw(env, name);
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || parsed < min || parsed > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  return parsed;
}

function url(env: Env, name: string, fallback: string, protocols: readonly string[]): string {
  const value = raw(env, name) ?? fallback;
  let protocol: string;
  try {
    protocol = new URL(value).protocol;
  } catch {
    // The message names the variable but never prints its value: it may contain a password.
    throw new Error(`${name} must be a URL`);
  }
  if (!protocols.includes(protocol)) throw new Error(`${name} must start with ${protocols.join(' or ')}`);
  return value;
}

function logLevel(env: Env): LogLevel {
  const value = raw(env, 'LOG_LEVEL') ?? 'info';
  const known = LOG_LEVELS.find((level) => level === value);
  if (!known) throw new Error(`LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}`);
  return known;
}
