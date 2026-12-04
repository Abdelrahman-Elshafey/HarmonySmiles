import { describe, expect, it } from 'vitest';
import { api } from './helpers.js';

// The gateway's own job: the pages, their security headers and caching. No unit test can see these,
// because they're set by Caddy, not by the API.

const expectSecurityHeaders = (headers: Headers) => {
  expect(headers.get('content-security-policy')).toContain("default-src 'self'");
  expect(headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  expect(headers.get('x-frame-options')).toBe('DENY');
  expect(headers.get('x-content-type-options')).toBe('nosniff');
  expect(headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  expect(headers.has('server')).toBe(false);
};

describe('pages', () => {
  it('the home page is served with the security headers, and re-checked on every visit', async () => {
    const response = await api('/');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expectSecurityHeaders(response.headers);
    expect(response.headers.get('cache-control')).toBe('no-cache');
  });

  it('a missing page gets the site’s 404 page, with the same headers', async () => {
    const response = await api('/no-such-page.html');
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('text/html');
    expectSecurityHeaders(response.headers);
  });

  it('repo notes (.md) are never served', async () => {
    expect((await api('/README.md')).status).toBe(404);
  });

  it('the pages’ script config points at /api', async () => {
    const response = await api('/page/config.js');
    expect(response.status).toBe(200);
    expect(response.text).toContain("'/api'");
  });
});

describe('API answers through the gateway', () => {
  it('carry the security headers too', async () => {
    const response = await api('/api/health');
    expectSecurityHeaders(response.headers);
  });
});
