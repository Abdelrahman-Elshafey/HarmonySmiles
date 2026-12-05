import { describe, expect, it } from 'vitest';
import * as contract from './contract.js';
import { api, expectAnswer, failureMessage, nextWeekday } from './helpers.js';

// The gateway's own job: the pages, their security headers and caching. No unit test can see these,
// because they're set by Caddy, not by the API.

export const expectSecurityHeaders = (headers: Headers) => {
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
  it('carry the security headers too, and are never cached by the gateway', async () => {
    const response = await api('/api/health');
    expectAnswer(response, 200, contract.health);
    expectSecurityHeaders(response.headers);
    expect(response.headers.has('cache-control')).toBe(false);
  });

  it('the API’s own JSON 404 keeps them (it is not the site’s 404 page)', async () => {
    const response = await api('/api/no-such-route');
    failureMessage(response, 404);
    expectSecurityHeaders(response.headers);
  });
});

describe('visitors', () => {
  it('each visitor has their own rate-limit count: the gateway passes X-Forwarded-For on, and the API reads the right hop', async () => {
    // Two new visitors in a row: each must start with the full allowance (120 slot lookups, 1 used).
    // With one proxy hop too few, the API sees every visitor as the same address, and the second
    // one finds the first one's request already counted.
    for (let visitor = 1; visitor <= 2; visitor += 1) {
      const response = await api(`/api/available-slots?date=${nextWeekday()}`);
      expectAnswer(response, 200, contract.slots);
      expect(response.headers.get('ratelimit')).toMatch(/;\s*r=119;/);
    }
  });
});
