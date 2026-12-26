import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../../electron/services/fsUtils';

export type WebAuthMode = 'tailscale' | 'password' | 'proxy';

const MIN_PASSWORD_LENGTH = 4;
const SCRYPT_KEY_BYTES = 64;
const MAX_FAILED_ATTEMPTS = 5;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
// 5회 연속 실패 시 짧은 점진적 대기(10초 → 30초 → 60초)로 자동화 공격만 차단한다.
const LOCKOUT_STEPS_MS = [10_000, 30_000, 60_000] as const;
const SESSION_SLIDING_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_MAX_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_TOUCH_PERSIST_MS = 60 * 60 * 1000;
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
  persistedSeenAt?: number;
};

export type AuthStatus = {
  mode: WebAuthMode;
  initialized: boolean;
  authenticated: boolean;
  tailscaleUser?: string;
  proxyUser?: string;
  lockedUntil?: string;
  sessions?: number;
};

export type LoginResult =
  | { ok: true; sid: string; cookie: string }
  | { ok: false; locked: true; retryAfterSec: number }
  | { ok: false; locked: false; remainingAttempts: number };

export type AuthManagerOptions = {
  stateDir: string;
  passwordFile?: string;
  secureCookie?: boolean;
  authMode?: WebAuthMode;
  allowedTailscaleUser?: string;
  /** `proxy` 모드에서 리버스 프록시가 주입하는 인증 사용자 헤더 이름(예: `Remote-User`). */
  proxyUserHeader?: string;
  /** `tailscale`·`proxy` 모드에서 허용할 특정 사용자(선택, 대소문자 무시). */
  allowedUser?: string;
};

const FORBIDDEN_PROXY_HEADERS = new Set([
  'host',
  'user-agent',
  'accept',
  'accept-language',
  'accept-encoding',
  'cookie',
  'origin',
  'referer',
  'connection',
  'content-type',
  'content-length',
]);

export function normalizeProxyUserHeader(header: string | undefined): string | undefined {
  const normalized = header?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (!/^[a-z0-9-]+$/.test(normalized) || FORBIDDEN_PROXY_HEADERS.has(normalized)) {
    throw new Error(`프록시 인증 헤더 이름(${header})이 올바르지 않습니다.`);
  }
  return normalized;
}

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

function parseCookieHeader(header: string | undefined): Record<string, string> {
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
  private readonly sessionsPath: string;
  private readonly secureCookie: boolean;
  readonly mode: WebAuthMode;
  readonly proxyUserHeader?: string;
  private readonly allowedUser?: string;
  readonly cookieName: string;
  private stored?: StoredAuth;
  private loadedFromFile = false;
  private readonly sessions = new Map<string, SessionRecord>();
  private failedAttempts = 0;
  private lastFailedAt = 0;
  private lockStage = 0;
  private lockedUntil = 0;

  constructor(options: AuthManagerOptions) {
    this.filePath = path.join(options.stateDir, 'auth.json');
    this.sessionsPath = path.join(options.stateDir, 'sessions.json');
    this.secureCookie = options.secureCookie ?? true;
    this.mode = options.authMode ?? 'password';
    this.proxyUserHeader = normalizeProxyUserHeader(options.proxyUserHeader);
    this.allowedUser =
      (options.allowedUser ?? options.allowedTailscaleUser)?.trim().toLowerCase() || undefined;
    this.cookieName = this.secureCookie ? '__Host-nairice_sid' : 'nairice_sid';
    this.loadSync(options.passwordFile);
  }

  private loadSync(passwordFile?: string): void {
    if (existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<StoredAuth>;
        if (typeof parsed.salt === 'string' && typeof parsed.hash === 'string') {
          this.stored = {
            salt: parsed.salt,
            hash: parsed.hash,
            updatedAt: parsed.updatedAt ?? new Date().toISOString(),
          };
          this.loadedFromFile = true;
          this.loadSessionsSync();
          return;
        }
      } catch {
        // Ignore malformed auth.json so initial setup can recover.
      }
    }
    if (passwordFile && existsSync(passwordFile)) {
      const initial = validateNewPassword(readFileSync(passwordFile, 'utf8'));
      const salt = randomBytes(16).toString('hex');
      const hash = hashPassword(initial, salt).toString('hex');
      this.stored = { salt, hash, updatedAt: new Date().toISOString() };
      this.loadSessionsSync();
    }
  }

  private loadSessionsSync(): void {
    if (!existsSync(this.sessionsPath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.sessionsPath, 'utf8')) as unknown;
      if (!Array.isArray(parsed)) return;
      const now = Date.now();
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const record = item as Partial<SessionRecord>;
        if (
          typeof record.id === 'string' &&
          record.id.length >= 32 &&
          typeof record.createdAt === 'number' &&
          typeof record.lastSeenAt === 'number'
        ) {
          this.sessions.set(record.id, {
            id: record.id,
            createdAt: record.createdAt,
            lastSeenAt: record.lastSeenAt,
            persistedSeenAt: record.lastSeenAt,
          });
        }
      }
      this.pruneSessions(now);
    } catch {
      // Corrupt session store is safely discarded.
    }
  }

  /** PC 앱에서 auth.json을 지워 비밀번호를 초기화하면 Docker 재시작 없이도 즉시 반영한다. */
  private syncExternalReset(): void {
    if (!this.loadedFromFile || existsSync(this.filePath)) return;
    this.stored = undefined;
    this.loadedFromFile = false;
    this.sessions.clear();
    this.failedAttempts = 0;
    this.lastFailedAt = 0;
    this.lockStage = 0;
    this.lockedUntil = 0;
    void fs.rm(this.sessionsPath, { force: true }).catch(() => undefined);
  }

  isInitialized(): boolean {
    this.syncExternalReset();
    return Boolean(this.stored);
  }

  authenticateTailscaleHeader(
    userLogin: string | undefined,
    fromLoopback: boolean,
  ): string | undefined {
    if (this.mode !== 'tailscale' || !fromLoopback) return undefined;
    const normalized = userLogin?.trim();
    if (!normalized) return undefined;
    if (this.allowedUser && normalized.toLowerCase() !== this.allowedUser) {
      return undefined;
    }
    return normalized;
  }

  authenticateProxyHeader(
    userLogin: string | undefined,
    fromTrustedNetwork: boolean,
  ): string | undefined {
    if (this.mode !== 'proxy' || !this.proxyUserHeader || !fromTrustedNetwork) return undefined;
    const normalized = userLogin?.trim();
    if (!normalized) return undefined;
    if (this.allowedUser && normalized.toLowerCase() !== this.allowedUser) {
      return undefined;
    }
    return normalized;
  }

  private pruneSessions(now = Date.now()): boolean {
    let removed = false;
    for (const [id, session] of this.sessions) {
      if (
        now - session.lastSeenAt > SESSION_SLIDING_MS ||
        now - session.createdAt > SESSION_MAX_MS
      ) {
        this.sessions.delete(id);
        removed = true;
      }
    }
    return removed;
  }

  hasSession(id: string) {
    this.syncExternalReset();
    this.pruneSessions();
    return this.sessions.has(id);
  }

  sessionCount(): number {
    this.syncExternalReset();
    this.pruneSessions();
    return this.sessions.size;
  }

  getSessionIdFromCookie(cookieHeader: string | undefined): string | undefined {
    const sid = parseCookieHeader(cookieHeader)[this.cookieName];
    return sid && sid.length >= 32 ? sid : undefined;
  }

  validateSession(cookieHeader: string | undefined): string | undefined {
    this.syncExternalReset();
    if (!this.stored) return undefined;
    const sid = this.getSessionIdFromCookie(cookieHeader);
    if (!sid) return undefined;
    const now = Date.now();
    const pruned = this.pruneSessions(now);
    const session = this.sessions.get(sid);
    if (!session) {
      if (pruned) void this.persistSessions();
      return undefined;
    }
    session.lastSeenAt = now;
    if (pruned || now - (session.persistedSeenAt ?? 0) >= SESSION_TOUCH_PERSIST_MS) {
      session.persistedSeenAt = now;
      void this.persistSessions();
    }
    return sid;
  }

  status(
    cookieHeader: string | undefined,
    externalUser?: { kind: 'tailscale' | 'proxy'; user: string },
  ): AuthStatus {
    this.syncExternalReset();
    if (this.mode === 'tailscale') {
      const tailscaleUser = externalUser?.kind === 'tailscale' ? externalUser.user : undefined;
      return {
        mode: 'tailscale',
        initialized: true,
        authenticated: Boolean(tailscaleUser),
        ...(tailscaleUser ? { tailscaleUser } : {}),
      };
    }
    if (this.mode === 'proxy') {
      const proxyUser = externalUser?.kind === 'proxy' ? externalUser.user : undefined;
      return {
        mode: 'proxy',
        initialized: true,
        authenticated: Boolean(proxyUser),
        ...(proxyUser ? { proxyUser } : {}),
      };
    }
    const now = Date.now();
    const sid = this.validateSession(cookieHeader);
    return {
      mode: 'password',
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
    this.loadedFromFile = true;
  }

  private async persistSessions(): Promise<void> {
    try {
      await fs.mkdir(path.dirname(this.sessionsPath), { recursive: true, mode: 0o700 });
      const rows = [...this.sessions.values()].map(({ id, createdAt, lastSeenAt }) => ({
        id,
        createdAt,
        lastSeenAt,
      }));
      await atomicWrite(this.sessionsPath, `${JSON.stringify(rows, null, 2)}\n`);
      try {
        chmodSync(this.sessionsPath, 0o600);
      } catch {
        // Windows NTFS ignores POSIX chmod.
      }
    } catch {
      // Session persistence failure is non-fatal; in-memory sessions still work.
    }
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
    this.sessions.set(sid, { id: sid, createdAt: now, lastSeenAt: now, persistedSeenAt: now });
    return sid;
  }

  async setup(password: string): Promise<{ sid: string; cookie: string }> {
    this.syncExternalReset();
    if (this.stored) {
      throw new Error('이미 비밀번호가 설정되어 있습니다.');
    }
    const valid = validateNewPassword(password);
    const salt = randomBytes(16).toString('hex');
    const hash = hashPassword(valid, salt).toString('hex');
    await this.persistAuth({ salt, hash, updatedAt: new Date().toISOString() });
    const sid = this.createSession();
    await this.persistSessions();
    return { sid, cookie: this.formatSetCookie(sid) };
  }

  async login(password: string): Promise<LoginResult> {
    this.syncExternalReset();
    if (!this.stored) throw new Error('먼저 접속 비밀번호를 설정하십시오.');
    const now = Date.now();
    if (this.lockedUntil > now) {
      return { ok: false, locked: true, retryAfterSec: Math.ceil((this.lockedUntil - now) / 1000) };
    }
    if (!this.verifyPassword(password)) {
      if (this.lastFailedAt && now - this.lastFailedAt > FAIL_WINDOW_MS) {
        this.failedAttempts = 0;
        this.lockStage = 0;
      }
      this.lastFailedAt = now;
      this.failedAttempts += 1;
      if (this.failedAttempts >= MAX_FAILED_ATTEMPTS) {
        const waitMs =
          LOCKOUT_STEPS_MS[Math.min(this.lockStage, LOCKOUT_STEPS_MS.length - 1)] ?? 60_000;
        this.lockStage = Math.min(this.lockStage + 1, LOCKOUT_STEPS_MS.length - 1);
        this.lockedUntil = now + waitMs;
        this.failedAttempts = 0;
        console.warn(
          `[auth] 연속 로그인 실패로 ${Math.ceil(waitMs / 1000)}초간 로그인을 대기합니다.`,
        );
        return { ok: false, locked: true, retryAfterSec: Math.ceil(waitMs / 1000) };
      }
      return {
        ok: false,
        locked: false,
        remainingAttempts: MAX_FAILED_ATTEMPTS - this.failedAttempts,
      };
    }
    this.failedAttempts = 0;
    this.lastFailedAt = 0;
    this.lockStage = 0;
    this.lockedUntil = 0;
    const sid = this.createSession();
    await this.persistSessions();
    return { ok: true, sid, cookie: this.formatSetCookie(sid) };
  }

  async changePassword(
    currentPassword: string,
    newPassword: string,
    keepSid?: string,
  ): Promise<void> {
    this.syncExternalReset();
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
    await this.persistSessions();
  }

  async logout(sid?: string, all = false): Promise<string> {
    if (all) {
      this.sessions.clear();
    } else if (sid) {
      this.sessions.delete(sid);
    }
    await this.persistSessions();
    return this.formatClearCookie();
  }
}
