import { statSync } from 'node:fs';
import { HEARTBEAT_FILE, STALE_AFTER_MS } from './heartbeat.js';

// Run by Docker: exit 0 when the heartbeat file is fresh, 1 otherwise.
try {
  process.exit(Date.now() - statSync(HEARTBEAT_FILE).mtimeMs < STALE_AFTER_MS ? 0 : 1);
} catch {
  process.exit(1);
}
