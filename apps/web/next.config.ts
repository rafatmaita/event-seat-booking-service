import type { NextConfig } from 'next';
import { fileURLToPath } from 'node:url';

// Fixed by `next build`, not read at run time (SPEC section 8). Outside Docker: API_REWRITE_TARGET=http://localhost:8080.
const apiTarget = process.env['API_REWRITE_TARGET'] ?? 'http://gateway:8080';

const config: NextConfig = {
  output: 'standalone',
  // The workspace root, so the standalone build includes the linked packages.
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  poweredByHeader: false,
  // The browser talks to this origin only; the gateway sits behind it.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiTarget}/:path*` }];
  },
};

export default config;
