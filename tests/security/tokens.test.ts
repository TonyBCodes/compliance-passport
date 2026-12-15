/**
 * tokens.test.ts — checks the signed, expiring tokens used for reminder
 * links and document view/print links (src/security/tokens.ts).
 */
import { describe, expect, it } from 'vitest';
import { signToken, verifyToken } from '../../src/security/tokens.js';

const SECRET = 'a-test-secret-that-is-long-enough-1234';
const NOW = new Date('2026-12-15T15:00:00Z'); // Tue Dec 15, 2026, 10:00 AM ET

describe('signed tokens', () => {
  it('round-trips the payload until it expires', () => {
    const token = signToken({ k: 'document', d: 'doc-1' }, SECRET, NOW, 300);
    expect(verifyToken(token, SECRET, NOW)).toMatchObject({ k: 'document', d: 'doc-1' });
    expect(verifyToken(token, SECRET, new Date(NOW.getTime() + 299_000))).not.toBeNull();
    expect(verifyToken(token, SECRET, new Date(NOW.getTime() + 301_000))).toBeNull();
  });

  it('refuses a token signed with another secret, or changed in any way', () => {
    const token = signToken({ k: 'document', d: 'doc-1' }, SECRET, NOW, 300);
    expect(verifyToken(token, SECRET + 'x', NOW)).toBeNull();
    const [body, sig] = token.split('.');
    const otherBody = Buffer.from(JSON.stringify({ k: 'document', d: 'doc-2', exp: 9e12 })).toString('base64url');
    expect(verifyToken(`${otherBody}.${sig}`, SECRET, NOW)).toBeNull();
    expect(verifyToken(`${body}.${sig}x`, SECRET, NOW)).toBeNull();
    expect(verifyToken(`${token}.extra`, SECRET, NOW)).toBeNull();
    expect(verifyToken('garbage', SECRET, NOW)).toBeNull();
  });

  it('refuses a weak secret', () => {
    expect(() => signToken({ k: 'x' }, 'short', NOW, 60)).toThrow(/at least 32 characters/);
  });
});
