import { env } from './env.js';

/** Fail once with a clear instruction instead of hundreds of connection errors. */
export default async function checkServicesAreRunning(): Promise<void> {
  let reason: string;
  try {
    const response = await fetch(`${env.gatewayUrl}/health`, { headers: { 'X-User-Id': 'test-runner' } });
    const health = (await response.json()) as { status?: string };
    if (response.status === 200 && health.status === 'ok') return;
    reason = `GET /health returned ${response.status} ${JSON.stringify(health)}`;
  } catch (error) {
    reason = `cannot reach ${env.gatewayUrl} (${(error as Error).message})`;
  }
  throw new Error(`Services are not ready: ${reason}. Run "docker compose up -d --wait" first.`);
}
