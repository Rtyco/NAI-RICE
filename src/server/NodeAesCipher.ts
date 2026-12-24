import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { TokenCipher } from '../../electron/services/TokenVault';

const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const KEY_SALT = Buffer.from('nai-rice-vault-key-v1', 'utf8');

function normalizeKey(raw: Buffer): Buffer {
  if (raw.length === KEY_BYTES) return raw;
  return scryptSync(raw, KEY_SALT, KEY_BYTES);
}

/**
 * Node.js AES-256-GCM implementation of TokenCipher for headless/Docker mode.
 * Wire format: [version:1][iv:12][authTag:16][ciphertext:*]
 */
export class NodeAesCipher implements TokenCipher {
  private readonly key: Buffer;

  constructor(options: { key?: Buffer | string; keyFile?: string }) {
    if (options.key !== undefined) {
      const buf =
        typeof options.key === 'string' ? Buffer.from(options.key.trim(), 'utf8') : options.key;
      if (!buf.length) throw new Error('볼트 암호화 키가 비어 있습니다.');
      this.key = normalizeKey(buf);
      return;
    }
    if (!options.keyFile) throw new Error('볼트 키 또는 키 파일 경로가 필요합니다.');
    this.key = loadOrCreateKeyFile(options.keyFile);
  }

  isEncryptionAvailable(): boolean {
    return this.key.length === KEY_BYTES;
  }

  encryptString(plainText: string): Buffer {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([Buffer.from([VERSION]), iv, tag, ciphertext]);
  }

  decryptString(encrypted: Buffer): string {
    if (encrypted.length < 1 + IV_BYTES + TAG_BYTES) {
      throw new Error('암호화된 토큰 형식이 올바르지 않습니다.');
    }
    if (encrypted[0] !== VERSION) {
      throw new Error('지원하지 않는 암호화 형식 버전입니다.');
    }
    const iv = encrypted.subarray(1, 1 + IV_BYTES);
    const tag = encrypted.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
    const ciphertext = encrypted.subarray(1 + IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }
}

function loadOrCreateKeyFile(keyFile: string): Buffer {
  if (existsSync(keyFile)) {
    const raw = readFileSync(keyFile, 'utf8').trim();
    if (!raw) throw new Error('볼트 키 파일이 비어 있습니다.');
    const decoded = /^[0-9a-f]{64}$/i.test(raw)
      ? Buffer.from(raw, 'hex')
      : Buffer.from(raw, 'utf8');
    return normalizeKey(decoded);
  }
  mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  const generated = randomBytes(KEY_BYTES);
  writeFileSync(keyFile, `${generated.toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
  try {
    chmodSync(keyFile, 0o600);
  } catch {
    // Windows NTFS ignores POSIX chmod.
  }
  return generated;
}
