import { describe, expect, it, vi } from 'vitest';

// The browser-only sync module is not needed here.
vi.mock('./sync', () => ({ api: vi.fn(), getSyncState: () => ({ session: null }) }));
const { fromBase64Url, pushSupported } = await import('./push');

describe('push', () => {
  it('decodes the server key (URL-safe base64, with or without padding)', () => {
    const bytes = Uint8Array.from({ length: 65 }, (_, i) => (i * 37 + 4) & 255);
    const b64u = Buffer.from(bytes).toString('base64url');
    expect([...fromBase64Url(b64u)]).toEqual([...bytes]);
    expect([...fromBase64Url(b64u + '=')]).toEqual([...bytes]);
    expect(fromBase64Url(b64u).length).toBe(65);
  });
  it('is off where the browser has no push', () => {
    expect(pushSupported()).toBe(false);
  });
});
