import type { NextConfig } from 'next';
import { fileURLToPath } from 'node:url';

// Fixed by `next build`, not read at run time (SPEC section 8). Outside Docker: API_REWRITE_TARGET=http://localhost:8080.
const apiTarget = process.env['API_REWRITE_TARGET'] ?? 'http://gateway:8080';

// No script policy: Next.js puts inline scripts in every page, and a nonce would make each page dynamic (SPEC section 11).
const securityHeaders = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
];

const config: NextConfig = {
  output: 'standalone',
  // The workspace root, so the standalone build includes the linked packages.
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  // The browser talks to this origin only; the gateway sits behind it.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiTarget}/:path*` }];
  },
};

export default config;
