import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../../electron/services/fsUtils';

const MIN_PASSWORD_LENGTH = 8;
const SCRYPT_KEY_BYTES = 64;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 5 * 60 * 1000;
const SESSION_SLIDING_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_MAX_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ACTIVE_SESSIONS = 32;

type StoredAuth = {
  salt: string;
  hash: string;
  updatedAt: string;
};

type SessionRecord = {
  id: string;
  createdAt: number;
  lastSeenAt: number;
};

export type AuthStatus = {
  initialized: boolean;
  authenticated: boolean;
  lockedUntil?: string;
  sessions?: number;
};

export type AuthManagerOptions = {
  stateDir: string;
  passwordFile?: string;
  secureCookie?: boolean;
};

function hashPassword(password: string, saltHex: string): Buffer {
  return scryptSync(password, Buffer.from(saltHex, 'hex'), SCRYPT_KEY_BYTES);
}

function validateNewPassword(password: string): string {
  const trimmed = password.trim();
  if (trimmed.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상 입력하십시오.`);
  }
  if (trimmed.length > 256) {
    throw new Error('비밀번호는 256자 이하로 입력하십시오.');
  }
  return trimmed;
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) result[key] = value;
  }
  return result;
}

export class AuthManager {
  private readonly filePath: string;
  private readonly secureCookie: boolean;
  readonly cookieName: string;
  private stored?: StoredAuth;
  private readonly sessions = new Map<string, SessionRecord>();
  private failedAttempts = 0;
  private lockedUntil = 0;

  constructor(options: AuthManagerOptions) {
    this.filePath = path.join(options.stateDir, 'auth.json');
    this.secureCookie = options.secureCookie ?? true;
    this.cookieName = this.secureCookie ? '__Host-nairice_sid' : 'nairice_sid';
    this.loadSync(options.passwordFile);
  }

  private loadSync(passwordFile?: string): void {
    if (existsSync(this.filePath)) {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<StoredAuth>;
      if (typeof parsed.salt === 'string' && typeof parsed.hash === 'string') {
        this.stored = {
          salt: parsed.salt,
          hash: parsed.hash,
          updatedAt: parsed.updatedAt ?? new Date().toISOString(),
        };
        return;
      }
    }
    if (passwordFile && existsSync(passwordFile)) {
      const initial = validateNewPassword(readFileSync(passwordFile, 'utf8'));
      const salt = randomBytes(16).toString('hex');
      const hash = hashPassword(initial, salt).toString('hex');
      this.stored = { salt, hash, updatedAt: new Date().toISOString() };
    }
  }

  isInitialized(): boolean {
    return Boolean(this.stored);
  }

  private pruneSessions(now = Date.now()): void {
    for (const [id, session] of this.sessions) {
      if (
        now - session.lastSeenAt > SESSION_SLIDING_MS ||
        now - session.createdAt > SESSION_MAX_MS
      ) {
        this.sessions.delete(id);
      }
    }
  }

  sessionCount(): number {
    this.pruneSessions();
    return this.sessions.size;
  }

  getSessionIdFromCookie(cookieHeader: string | undefined): string | undefined {
    const sid = parseCookieHeader(cookieHeader)[this.cookieName];
    return sid && sid.length >= 32 ? sid : undefined;
  }

  validateSession(cookieHeader: string | undefined): string | undefined {
    if (!this.stored) return undefined;
    const sid = this.getSessionIdFromCookie(cookieHeader);
    if (!sid) return undefined;
    const now = Date.now();
    this.pruneSessions(now);
    const session = this.sessions.get(sid);
    if (!session) return undefined;
    session.lastSeenAt = now;
    return sid;
  }

  status(cookieHeader: string | undefined): AuthStatus {
    const now = Date.now();
    const sid = this.validateSession(cookieHeader);
    return {
      initialized: this.isInitialized(),
      authenticated: Boolean(sid),
      ...(this.lockedUntil > now ? { lockedUntil: new Date(this.lockedUntil).toISOString() } : {}),
      ...(sid ? { sessions: this.sessionCount() } : {}),
    };
  }

  formatSetCookie(sid: string): string {
    const attrs = [
      `${this.cookieName}=${sid}`,
      'HttpOnly',
      'SameSite=Strict',
      'Path=/',
      `Max-Age=${Math.floor(SESSION_SLIDING_MS / 1000)}`,
    ];
    if (this.secureCookie) attrs.push('Secure');
    return attrs.join('; ');
  }

  formatClearCookie(): string {
    const attrs = [`${this.cookieName}=`, 'HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=0'];
    if (this.secureCookie) attrs.push('Secure');
    return attrs.join('; ');
  }

  private verifyPassword(password: string): boolean {
    if (!this.stored) return false;
    const candidate = hashPassword(password.trim(), this.stored.salt);
    const expected = Buffer.from(this.stored.hash, 'hex');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  }

  private async persistAuth(stored: StoredAuth): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    await atomicWrite(this.filePath, `${JSON.stringify(stored, null, 2)}\n`);
    try {
      chmodSync(this.filePath, 0o600);
    } catch {
      // Windows NTFS ignores POSIX chmod.
    }
    this.stored = stored;
  }

  private createSession(): string {
    this.pruneSessions();
    while (this.sessions.size >= MAX_ACTIVE_SESSIONS) {
      let oldestId: string | undefined;
      let oldestSeen = Infinity;
      for (const [id, record] of this.sessions) {
        if (record.lastSeenAt < oldestSeen) {
          oldestSeen = record.lastSeenAt;
          oldestId = id;
        }
      }
      if (!oldestId) break;
      this.sessions.delete(oldestId);
    }
    const sid = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.sessions.set(sid, { id: sid, createdAt: now, lastSeenAt: now });
    return sid;
  }

  async setup(password: string): Promise<{ sid: string; cookie: string }> {
    if (this.stored) {
      throw new Error('이미 비밀번호가 설정되어 있습니다.');
    }
    const valid = validateNewPassword(password);
    const salt = randomBytes(16).toString('hex');
    const hash = hashPassword(valid, salt).toString('hex');
    await this.persistAuth({ salt, hash, updatedAt: new Date().toISOString() });
    const sid = this.createSession();
    return { sid, cookie: this.formatSetCookie(sid) };
  }

  login(
    password: string,
  ): { sid: string; cookie: string } | { locked: true; retryAfterSec: number } | null {
    if (!this.stored) throw new Error('먼저 접속 비밀번호를 설정하십시오.');
    const now = Date.now();
    if (this.lockedUntil > now) {
      return { locked: true, retryAfterSec: Math.ceil((this.lockedUntil - now) / 1000) };
    }
    if (!this.verifyPassword(password)) {
      this.failedAttempts += 1;
      if (this.failedAttempts >= MAX_FAILED_ATTEMPTS) {
        this.lockedUntil = now + LOCKOUT_MS;
        this.failedAttempts = 0;
        console.warn('[auth] 연속 로그인 실패로 5분간 로그인을 잠급니다.');
        return { locked: true, retryAfterSec: Math.ceil(LOCKOUT_MS / 1000) };
      }
      return null;
    }
    this.failedAttempts = 0;
    this.lockedUntil = 0;
    const sid = this.createSession();
    return { sid, cookie: this.formatSetCookie(sid) };
  }

  async changePassword(
    currentPassword: string,
    newPassword: string,
    keepSid?: string,
  ): Promise<void> {
    if (!this.stored) throw new Error('비밀번호가 설정되어 있지 않습니다.');
    if (!this.verifyPassword(currentPassword)) {
      throw new Error('현재 비밀번호가 올바르지 않습니다.');
    }
    const valid = validateNewPassword(newPassword);
    const salt = randomBytes(16).toString('hex');
    const hash = hashPassword(valid, salt).toString('hex');
    await this.persistAuth({ salt, hash, updatedAt: new Date().toISOString() });
    for (const id of [...this.sessions.keys()]) {
      if (id !== keepSid) this.sessions.delete(id);
    }
  }

  logout(sid?: string, all = false): string {
    if (all) {
      this.sessions.clear();
    } else if (sid) {
      this.sessions.delete(sid);
    }
    return this.formatClearCookie();
  }
}
