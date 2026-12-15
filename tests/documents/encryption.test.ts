/**
 * encryption.test.ts — checks the app-level encryption of stored originals
 * (src/documents/encryption.ts).
 *
 * The rules these tests protect:
 *   - what is stored never contains the original bytes
 *   - a stored file opens only for the same company AND the same document
 *   - any change to a stored file is detected (nothing half-decrypted)
 *   - old files still open after a new master key is added (key rotation)
 *   - a missing or malformed key setting stops storage, without printing keys
 */
import { describe, expect, it } from 'vitest';
import { decryptDocument, encryptDocument, encryptionKeyVersion, keyProviderFromEnv, MasterKeyProvider } from '../../src/documents/encryption.js';
import { testKeys } from '../doubles/index.js';

const IDS = { company_id: 'company-1', document_id: 'doc-1' };
const PLAIN = new TextEncoder().encode('%PDF-1.7 CPR card for a test person, expires 2028-11-30');

describe('encrypting stored documents', () => {
  it('round-trips, and the stored bytes do not contain the original', () => {
    const keys = testKeys();
    const stored = encryptDocument(PLAIN, IDS, keys);
    expect(Buffer.from(stored).includes(Buffer.from('CPR card'))).toBe(false);
    expect(Buffer.from(decryptDocument(stored, IDS, keys))).toEqual(Buffer.from(PLAIN));
  });

  it('gives different ciphertext each time (a fresh data key and IV per file)', () => {
    const keys = testKeys();
    expect(Buffer.from(encryptDocument(PLAIN, IDS, keys))).not.toEqual(Buffer.from(encryptDocument(PLAIN, IDS, keys)));
  });

  it('opens only for the same company and the same document', () => {
    const keys = testKeys();
    const stored = encryptDocument(PLAIN, IDS, keys);
    expect(() => decryptDocument(stored, { ...IDS, company_id: 'company-2' }, keys)).toThrow();
    expect(() => decryptDocument(stored, { ...IDS, document_id: 'doc-2' }, keys)).toThrow();
  });

  it('detects any change to the stored file', () => {
    const keys = testKeys();
    const stored = Buffer.from(encryptDocument(PLAIN, IDS, keys));
    for (const at of [10, 40, 70, stored.length - 1]) {
      const tampered = Buffer.from(stored);
      tampered[at] = tampered[at]! ^ 0x01;
      expect(() => decryptDocument(tampered, IDS, keys)).toThrow();
    }
    expect(() => decryptDocument(new TextEncoder().encode('not encrypted'), IDS, keys)).toThrow(/Not an encrypted document/);
  });

  it('gives each company its own key', () => {
    const keys = testKeys();
    expect(keys.companyKey('company-1', 1).equals(keys.companyKey('company-2', 1))).toBe(false);
    expect(keys.companyKey('company-1', 1).equals(keys.companyKey('company-1', 1))).toBe(true);
  });

  it('keeps old files readable after a new master key is added', () => {
    const before = testKeys([1]);
    const stored = encryptDocument(PLAIN, IDS, before);
    const after = testKeys([1, 2]);
    expect(after.currentVersion).toBe(2);
    expect(encryptionKeyVersion(stored)).toBe(1);
    expect(Buffer.from(decryptDocument(stored, IDS, after))).toEqual(Buffer.from(PLAIN));
    expect(encryptionKeyVersion(encryptDocument(PLAIN, IDS, after))).toBe(2);
    // Removing key 1 too early makes version-1 files unreadable: back keys up.
    expect(() => decryptDocument(stored, IDS, testKeys([2]))).toThrow(/version 1 is not configured/);
  });
});

describe('reading the key setting', () => {
  const key = (fill: number) => Buffer.alloc(32, fill).toString('base64');

  it('reads numbered keys and uses the highest number for new files', () => {
    const keys = keyProviderFromEnv({ DOCUMENT_MASTER_KEYS: `1:${key(1)}, 2:${key(2)}` });
    expect(keys.currentVersion).toBe(2);
  });

  it('refuses a missing, malformed or wrong-length setting, without echoing the key', () => {
    expect(() => keyProviderFromEnv({})).toThrow(/not set/);
    expect(() => keyProviderFromEnv({ DOCUMENT_MASTER_KEYS: key(1) })).toThrow(/malformed/);
    const short = Buffer.alloc(16, 7).toString('base64');
    let message = '';
    try {
      keyProviderFromEnv({ DOCUMENT_MASTER_KEYS: `1:${short}` });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/exactly 32 bytes/);
    expect(message).not.toContain(short);
    expect(() => new MasterKeyProvider(new Map())).toThrow(/At least one/);
  });
});
