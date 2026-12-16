import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const conf = readFileSync(new URL('../../infrastructure/nginx/nginx.conf', import.meta.url), 'utf8');

// What Nginx itself can answer is also tested through the gateway (error-contract, gateway-errors and the resilience
// files). A 503 of its own cannot be provoked from outside, so this checks the line that covers it.
describe('nginx.conf: every error Nginx produces has a JSON body', () => {
  it('maps 502, 503 and 504 to the one 503 JSON answer', () => {
    expect(conf).toMatch(/error_page 502 503 504 = @unavailable;/);
    expect(conf).toMatch(/location @unavailable \{[^}]*return 503 '\{"error":\{"code":"SERVICE_UNAVAILABLE"/s);
  });

  it('answers 405 and 501 in JSON, and refuses methods the API does not use before they reach Node', () => {
    expect(conf).toMatch(/error_page 405 = @method_not_allowed;/);
    expect(conf).toMatch(/error_page 501 = \/_not_implemented;/);
    expect(conf).toMatch(/if \(\$request_method !~ \^\(GET\|HEAD\|POST\|PUT\|PATCH\|DELETE\|OPTIONS\)\$\)/);
  });

  it('answers 505 and its own 500 in JSON as well', () => {
    expect(conf).toMatch(/error_page 505 = \/_version_not_supported;/);
    expect(conf).toMatch(/error_page 500 = @internal_error;/);
    expect(conf).toMatch(/location @internal_error \{[^}]*return 500 '\{"error":\{"code":"INTERNAL_ERROR"/s);
  });
});
