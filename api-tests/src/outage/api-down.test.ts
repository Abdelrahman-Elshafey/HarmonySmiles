import { describe, expect, it } from 'vitest';
import { api } from '../helpers.js';

// Run by run.sh after it stopped the API too (phase api-down). The pages must still load and show
// their own error, so the gateway's answer for /api/* is what they have to survive.

describe('with the API down', () => {
  it('an API call is a 502 with an empty body (not JSON, not a page)', async () => {
    const response = await api('/api/health');
    expect(response.status).toBe(502);
    expect(response.text).toBe('');
  });

  it('the pages are still served', async () => {
    const response = await api('/');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
  });
});
