import { z } from 'zod';

const seconds = z.number().int().positive().max(315360000);
const access = z.string().regex(/^gh[ou]_[A-Za-z0-9_]+$/);
const refresh = z.string().regex(/^ghr_[A-Za-z0-9_]+$/);
const login = z.string().regex(/^[a-zA-Z0-9-]{1,39}$/);
const device = z.object({
  device_code: z.string().min(1),
  user_code: z.string().regex(/^[A-Z0-9-]{4,32}$/),
  verification_uri: z.string().regex(/^https:\/\/github\.com\/login\/device\/?$/),
  expires_in: seconds,
  interval: seconds.default(5),
});
const tokens = z.object({
  access_token: access,
  expires_in: seconds.optional(),
  refresh_token: refresh.optional(),
  refresh_token_expires_in: seconds.optional(),
});
const record = z.object({
  clientId: z.string().min(1),
  login,
  token: access,
  expiresAt: z.number().positive().optional(),
  refreshToken: refresh.optional(),
  refreshExpiresAt: z.number().positive().optional(),
});
export type OAuthRecord = z.infer<typeof record>;
export type DeviceGrant = {
  deviceCode: string;
  code: string;
  expiresAt: number;
  interval: number;
  next: number;
};

const retry = 'GitHub 인증 서버에 연결하지 못했습니다. 잠시 후 다시 시도하십시오.';
const invalid = 'GitHub 인증 응답을 확인하지 못했습니다. 다시 로그인하십시오.';
const reconnect =
  'GitHub 인증이 만료되었거나 권한이 취소되었습니다. 연결을 해제한 뒤 다시 로그인하십시오.';
const misconfigured = 'GitHub OAuth App의 Client ID와 기기 인증 설정을 확인하십시오.';

export function parseOAuthRecord(value: string): OAuthRecord {
  try {
    return record.parse(JSON.parse(value));
  } catch {
    throw new Error(
      '저장된 GitHub 인증 정보를 읽지 못했습니다. 연결을 해제한 뒤 다시 로그인하십시오.',
    );
  }
}

function credentials(data: unknown) {
  const result = tokens.safeParse(data);
  if (!result.success) throw new Error(invalid);
  const t = result.data;
  return {
    token: t.access_token,
    expiresAt: t.expires_in && Date.now() + t.expires_in * 1000,
    refreshToken: t.refresh_token,
    refreshExpiresAt: t.refresh_token_expires_in && Date.now() + t.refresh_token_expires_in * 1000,
  };
}

export class CopilotOAuth {
  constructor(
    readonly clientId: string,
    private readonly request: typeof fetch = fetch,
  ) {}

  private async github(url: string, init: RequestInit, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(15000);
    const response = await this.request(url, {
      ...init,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    }).catch(() => {
      throw new Error(retry);
    });
    if (response.status === 401) throw new Error(reconnect);
    if (response.status >= 500 || response.status === 429) throw new Error(retry);
    const body: unknown = await response.json().catch(() => undefined);
    const error = z.object({ error: z.string(), interval: seconds.optional() }).safeParse(body);
    if (error.success) {
      switch (error.data.error) {
        case 'authorization_pending':
        case 'slow_down':
          return error.data;
        case 'access_denied':
          throw new Error('GitHub 로그인을 취소했습니다.');
        case 'expired_token':
          throw new Error('GitHub 인증 코드가 만료되었습니다. 다시 로그인하십시오.');
        case 'bad_refresh_token':
        case 'invalid_grant':
          throw new Error(reconnect);
        case 'device_flow_disabled':
        case 'incorrect_client_credentials':
          throw new Error(misconfigured);
        default:
          throw new Error(invalid);
      }
    }
    if (!response.ok) throw new Error(retry);
    return body;
  }

  private post(
    endpoint: 'device/code' | 'oauth/access_token',
    params: Record<string, string>,
    signal?: AbortSignal,
  ) {
    return this.github(
      'https://github.com/login/' + endpoint,
      {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new URLSearchParams({ client_id: this.clientId, ...params }),
      },
      signal,
    );
  }

  async begin(signal: AbortSignal): Promise<DeviceGrant> {
    if (!this.clientId) throw new Error(misconfigured);
    const result = device.safeParse(
      await this.post('device/code', { scope: 'offline_access' }, signal),
    );
    if (!result.success) throw new Error(invalid);
    const d = result.data;
    const interval = d.interval * 1000;
    return {
      deviceCode: d.device_code,
      code: d.user_code,
      expiresAt: Date.now() + Math.min(d.expires_in, 900) * 1000,
      interval,
      next: Date.now() + interval,
    };
  }

  async poll(grant: DeviceGrant, signal: AbortSignal): Promise<OAuthRecord | undefined> {
    if (Date.now() < grant.next) return;
    const data = await this.post(
      'oauth/access_token',
      {
        device_code: grant.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      },
      signal,
    );
    const pending = z
      .object({
        error: z.enum(['slow_down', 'authorization_pending']),
        interval: seconds.optional(),
      })
      .safeParse(data);
    if (pending.success) {
      if (pending.data.error === 'slow_down')
        grant.interval = Math.max(grant.interval + 5000, (pending.data.interval ?? 0) * 1000);
      grant.next = Date.now() + grant.interval;
      return;
    }
    const issued = credentials(data);
    const user = await this.user(issued.token, signal);
    return { ...issued, login: user, clientId: this.clientId };
  }

  async user(token: string, signal?: AbortSignal) {
    const result = z.object({ login }).safeParse(
      await this.github(
        'https://api.github.com/user',
        {
          headers: {
            Authorization: 'Bearer ' + token,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'NAI-RICE',
          },
        },
        signal,
      ),
    );
    if (!result.success) throw new Error(invalid);
    return result.data.login;
  }

  async renew(saved: OAuthRecord): Promise<OAuthRecord> {
    if (!saved.refreshToken || (saved.refreshExpiresAt && saved.refreshExpiresAt <= Date.now()))
      throw new Error(reconnect);
    const data = await this.post('oauth/access_token', {
      grant_type: 'refresh_token',
      refresh_token: saved.refreshToken,
    });
    const issued = credentials(data);
    return {
      ...saved,
      ...issued,
      refreshToken: issued.refreshToken ?? saved.refreshToken,
      refreshExpiresAt: issued.refreshExpiresAt ?? saved.refreshExpiresAt,
    };
  }
}
