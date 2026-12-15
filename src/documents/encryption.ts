/**
 * encryption.ts — encrypts every stored document with a key that belongs
 * to its company, on top of the storage provider's own disk encryption.
 *
 * WHY TWO LAYERS
 *   Supabase already encrypts its disks ("at rest"). That protects against
 *   a stolen disk, but not against someone who gets read access to the
 *   storage bucket (a leaked service key, a mis-set policy, a backup copy
 *   sent to the wrong place). With this second layer, a file taken from
 *   storage is useless without our key, and a file from one company cannot
 *   be decrypted with another company's key.
 *
 * HOW IT WORKS ("envelope encryption", the standard pattern)
 *   1. Each file gets its own random 256-bit data key.
 *   2. The file is encrypted with that data key using AES-256-GCM, which
 *      also detects any change to the file (tampering fails loudly).
 *   3. The data key is itself encrypted ("wrapped") with the company's key.
 *   4. The company's key is derived from a master key with HKDF, using the
 *      company id, so every company has a different key but we only have
 *      to guard one secret (DOCUMENT_MASTER_KEYS).
 *   5. The company id and document id are bound into the encryption
 *      ("additional authenticated data"), so a file copied onto another
 *      company's or document's record will refuse to decrypt.
 *
 * KEY VERSIONS
 *   DOCUMENT_MASTER_KEYS holds one or more numbered keys, e.g.
 *   "1:<base64>,2:<base64>". New files use the highest number; old files
 *   say which version they used, so a key can be replaced (rotated)
 *   without losing older files. Re-encrypting old files with the new key
 *   is a follow-up job.
 *
 * LIMITS TO KNOW ABOUT
 *   - If the master key is lost, the files cannot be recovered. It must be
 *     backed up somewhere safe outside the app (e.g. a password manager
 *     with the owner's recovery kit).
 *   - Moving the master key into a key-management service (KMS) is the
 *     next step up (security baseline), and would also allow destroying a
 *     single company's key ("crypto-shredding").
 *
 * FILE LAYOUT (all lengths in bytes)
 *   "CPE1" (4) | key version (2) | key IV (12) | wrapped data key (32) |
 *   key tag (16) | data IV (12) | data tag (16) | encrypted file (rest)
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const MAGIC = Buffer.from('CPE1', 'latin1');
const HEADER_BYTES = 4 + 2 + 12 + 32 + 16 + 12 + 16;

/** Which company and document a file belongs to (bound into the encryption). */
export interface DocumentIds {
  company_id: string;
  document_id: string;
}

/** Supplies company keys. Tests use a fixed key; production uses the environment (later a KMS). */
export interface KeyProvider {
  /** The key version new files are encrypted with. */
  readonly currentVersion: number;
  /** The 32-byte key for one company and key version. */
  companyKey(companyId: string, version: number): Buffer;
}

/**
 * MasterKeyProvider — derives one key per company from numbered master keys.
 * Takes (constructor): a map of version number to 32-byte master key.
 */
export class MasterKeyProvider implements KeyProvider {
  readonly currentVersion: number;

  constructor(private readonly masters: Map<number, Buffer>) {
    if (masters.size === 0) throw new Error('At least one document master key is needed.');
    for (const [v, key] of masters) {
      if (key.length !== 32) throw new Error(`Document master key ${v} must be exactly 32 bytes.`);
    }
    this.currentVersion = Math.max(...masters.keys());
  }

  /**
   * companyKey — HKDF-SHA256(master key, salt, "company:<id>").
   * The same inputs always give the same key, so nothing per company has
   * to be stored, and knowing one company's key reveals nothing about
   * another's.
   */
  companyKey(companyId: string, version: number): Buffer {
    const master = this.masters.get(version);
    if (!master) throw new Error(`Document key version ${version} is not configured.`);
    return Buffer.from(hkdfSync('sha256', master, 'compliance-passport/documents/v1', `company:${companyId}`, 32));
  }
}

/**
 * keyProviderFromEnv — reads DOCUMENT_MASTER_KEYS ("1:<base64>,2:<base64>").
 * Throws a clear error (never printing a key) if it is missing or malformed,
 * so documents are never stored unencrypted by mistake.
 */
export function keyProviderFromEnv(env: NodeJS.ProcessEnv = process.env): MasterKeyProvider {
  const raw = env.DOCUMENT_MASTER_KEYS;
  if (!raw) throw new Error('DOCUMENT_MASTER_KEYS is not set: documents cannot be stored.');
  const masters = new Map<number, Buffer>();
  for (const part of raw.split(',')) {
    const [version, key] = part.trim().split(':');
    if (!version || !key || !/^\d+$/.test(version)) throw new Error('DOCUMENT_MASTER_KEYS is malformed (expected "1:<base64>").');
    masters.set(Number(version), Buffer.from(key, 'base64'));
  }
  return new MasterKeyProvider(masters);
}

/** The text bound into the encryption: ties a file to its company and document. */
function boundTo(ids: DocumentIds, part: 'key' | 'data'): Buffer {
  return Buffer.from(`${ids.company_id}/${ids.document_id}/${part}`, 'utf8');
}

/**
 * encryptDocument — encrypts a file for storage.
 * Takes: the file bytes, its ids and the key provider.
 * Returns: the encrypted file (header + ciphertext).
 */
export function encryptDocument(bytes: Uint8Array, ids: DocumentIds, keys: KeyProvider): Uint8Array {
  const version = keys.currentVersion;
  const dataKey = randomBytes(32);

  // Encrypt the file with its own data key.
  const dataIv = randomBytes(12);
  const dataCipher = createCipheriv('aes-256-gcm', dataKey, dataIv);
  dataCipher.setAAD(boundTo(ids, 'data'));
  const ciphertext = Buffer.concat([dataCipher.update(bytes), dataCipher.final()]);
  const dataTag = dataCipher.getAuthTag();

  // Wrap the data key with the company key.
  const keyIv = randomBytes(12);
  const keyCipher = createCipheriv('aes-256-gcm', keys.companyKey(ids.company_id, version), keyIv);
  keyCipher.setAAD(boundTo(ids, 'key'));
  const wrappedKey = Buffer.concat([keyCipher.update(dataKey), keyCipher.final()]);
  const keyTag = keyCipher.getAuthTag();

  const versionBytes = Buffer.alloc(2);
  versionBytes.writeUInt16BE(version);
  return Buffer.concat([MAGIC, versionBytes, keyIv, wrappedKey, keyTag, dataIv, dataTag, ciphertext]);
}

/** encryptionKeyVersion — reads which key version a stored file used. */
export function encryptionKeyVersion(encrypted: Uint8Array): number {
  const buf = Buffer.from(encrypted);
  if (buf.length < HEADER_BYTES || !buf.subarray(0, 4).equals(MAGIC)) throw new Error('Not an encrypted document.');
  return buf.readUInt16BE(4);
}

/**
 * decryptDocument — turns a stored file back into the original bytes.
 * Throws if the file was changed, belongs to another company or document,
 * or the key version is unknown. Never returns partly decrypted data.
 */
export function decryptDocument(encrypted: Uint8Array, ids: DocumentIds, keys: KeyProvider): Uint8Array {
  const buf = Buffer.from(encrypted);
  const version = encryptionKeyVersion(buf);
  let at = 6;
  const take = (n: number) => buf.subarray(at, (at += n));
  const keyIv = take(12);
  const wrappedKey = take(32);
  const keyTag = take(16);
  const dataIv = take(12);
  const dataTag = take(16);
  const ciphertext = buf.subarray(at);

  const keyDecipher = createDecipheriv('aes-256-gcm', keys.companyKey(ids.company_id, version), keyIv);
  keyDecipher.setAAD(boundTo(ids, 'key'));
  keyDecipher.setAuthTag(keyTag);
  const dataKey = Buffer.concat([keyDecipher.update(wrappedKey), keyDecipher.final()]);

  const dataDecipher = createDecipheriv('aes-256-gcm', dataKey, dataIv);
  dataDecipher.setAAD(boundTo(ids, 'data'));
  dataDecipher.setAuthTag(dataTag);
  return Buffer.concat([dataDecipher.update(ciphertext), dataDecipher.final()]);
}
