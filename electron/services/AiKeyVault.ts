import { withVaultLock, type TokenCipher } from './TokenVault';
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { compatibleAddress, parseVertexServiceAccountJson } from '../../src/core/ai/agentSecurity';
import { maskMcpToken } from '../../src/core/ai/mcpConfig';
import type {
  AgentKeyStatus,
  AgentProviderKind,
  AgentSettings,
  VertexAuthMode,
} from '../../src/core/ai/types';
import { copilotPrefix, removeCopilotAccount } from './ai/CopilotLogin';
import { type CopilotOAuth, parseOAuthRecord, type OAuthRecord } from './ai/CopilotOAuth';
import { savedCopilotAccount, type CopilotAccount } from './ai/CopilotProvider';
import { atomicWrite } from './fsUtils';

const AGENT_PROVIDERS: AgentProviderKind[] = [
  'openai-compat',
  'gemini',
  'vertex',
  'anthropic',
  'copilot',
];

/** 암호화한 키와 토큰을 base64로 저장한다. */
type AiVaultFile = {
  copilotOAuth?: string;
  mcpToken?: string;
  compatibleKeys?: Record<string, string>;
  vertexKeys?: Partial<Record<VertexAuthMode, string>>;
  providerKeys?: Partial<Record<AgentProviderKind, string>>;
};

export type AiKeyVaultStatus = {
  tokenStored: boolean;
  tokenUnreadable?: boolean;
  tokenPreview: string;
  secureStorageAvailable: boolean;
};

function readVaultFile(text: string): AiVaultFile {
  const value = JSON.parse(text) as Partial<AiVaultFile>;
  const providerKeys: Partial<Record<AgentProviderKind, string>> = {};
  if (value.providerKeys && typeof value.providerKeys === 'object') {
    for (const provider of AGENT_PROVIDERS) {
      const encoded = value.providerKeys[provider];
      if (typeof encoded === 'string' && encoded) providerKeys[provider] = encoded;
    }
  }
  return {
    ...(typeof value.copilotOAuth === 'string' && value.copilotOAuth
      ? { copilotOAuth: value.copilotOAuth }
      : {}),
    ...(typeof value.mcpToken === 'string' && value.mcpToken ? { mcpToken: value.mcpToken } : {}),
    ...(value.vertexKeys && typeof value.vertexKeys === 'object'
      ? { vertexKeys: value.vertexKeys }
      : {}),
    ...(value.compatibleKeys && typeof value.compatibleKeys === 'object'
      ? { compatibleKeys: value.compatibleKeys }
      : {}),
    ...(Object.keys(providerKeys).length ? { providerKeys } : {}),
  };
}

function addressId(endpoint: string) {
  return createHash('sha256').update(endpoint).digest('hex');
}

export class AiKeyVault {
  private readonly filePath: string;
  readonly copilotPrefix: string;
  private temporaryCopilot?: string;
  private verifiedUntil = 0;

  constructor(
    userDataDirectory: string,
    private readonly cipher: TokenCipher,
    private readonly settings?: () => AgentSettings,
    readonly web = false,
    readonly oauth?: CopilotOAuth,
  ) {
    this.filePath = path.join(userDataDirectory, 'ai-keys.vault');
    this.copilotPrefix = copilotPrefix(userDataDirectory, this.web);
  }

  private async load(): Promise<AiVaultFile> {
    try {
      return readVaultFile(await fs.readFile(this.filePath, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
  }

  private write(file: AiVaultFile): Promise<void> {
    return atomicWrite(this.filePath, JSON.stringify(file));
  }

  private requireCipher(label = 'MCP 토큰'): void {
    if (!this.cipher.isEncryptionAvailable()) {
      throw new Error(`운영체제 보안 저장소를 사용할 수 없어 ${label}을(를) 저장하지 않았습니다.`);
    }
  }

  async readMcpToken(): Promise<string | undefined> {
    return this.mcpToken(await this.load());
  }

  private mcpToken(file: AiVaultFile) {
    if (!this.cipher.isEncryptionAvailable() || !file.mcpToken) return undefined;
    try {
      return this.cipher.decryptString(Buffer.from(file.mcpToken, 'base64'));
    } catch {
      return undefined;
    }
  }

  async getStatus(): Promise<AiKeyVaultStatus> {
    const secureStorageAvailable = this.cipher.isEncryptionAvailable();
    const file = await this.load();
    const token = this.mcpToken(file);
    const tokenUnreadable = secureStorageAvailable && !token && !!file.mcpToken;
    return {
      tokenStored: Boolean(token),
      ...(tokenUnreadable ? { tokenUnreadable } : {}),
      tokenPreview: token ? maskMcpToken(token) : '',
      secureStorageAvailable,
    };
  }

  async ensureMcpToken(): Promise<string> {
    return withVaultLock(this.filePath, async () => {
      const file = await this.load();
      const existing = this.mcpToken(file);
      if (existing) return existing;
      this.requireCipher();
      if (file.mcpToken)
        throw new Error(
          '저장된 MCP 토큰을 읽을 수 없습니다. 보안 저장소를 확인하거나 토큰을 재발급하십시오.',
        );
      return this.replaceMcpToken();
    });
  }

  regenerateMcpToken() {
    return withVaultLock(this.filePath, () => this.replaceMcpToken());
  }

  private async replaceMcpToken() {
    this.requireCipher('MCP 토큰');
    const token = randomBytes(32).toString('hex');
    const file = await this.load();
    file.mcpToken = this.cipher.encryptString(token).toString('base64');
    await this.write(file);
    return token;
  }

  private decrypt(encoded: string) {
    try {
      const value = this.cipher.decryptString(Buffer.from(encoded, 'base64'));
      if (value) return value;
    } catch {
      // Keep platform errors out of the renderer.
    }
    throw new Error(
      '저장된 인증 정보를 읽을 수 없습니다. 보안 저장소를 확인하거나 인증 정보를 다시 등록하십시오.',
    );
  }

  private compatibleKey(file: AiVaultFile, endpoint: string) {
    if (!endpoint) return;
    const encoded =
      file.compatibleKeys?.[addressId(endpoint)] ??
      (this.web ? file.providerKeys?.['openai-compat'] : undefined);
    if (!encoded) return;
    const binding = JSON.parse(this.decrypt(encoded)) as { endpoint: string; key: string };
    return compatibleAddress(binding.endpoint) === endpoint ? binding.key : undefined;
  }

  private async changeCompatibleKey(endpoint: string, key?: string, bind = false) {
    if (!endpoint) throw new Error('OpenAI 호환 API 주소를 확인하십시오.');
    this.requireCipher('API 키');
    const file = await this.load();
    const legacy = file.providerKeys?.['openai-compat'];
    if (bind) {
      if (
        this.web ||
        !legacy ||
        this.compatibleKey(file, endpoint) ||
        endpoint !== compatibleAddress(this.settings?.().baseUrl ?? '')
      )
        throw new Error('기존 키를 연결할 수 없습니다. API 주소와 저장된 키를 확인하십시오.');
      key = this.decrypt(legacy);
      delete file.providerKeys?.['openai-compat'];
    } else if (this.web && legacy) {
      try {
        if (this.compatibleKey({ providerKeys: file.providerKeys }, endpoint))
          delete file.providerKeys?.['openai-compat'];
      } catch {
        // An unreadable legacy binding may belong to a different address.
      }
    }
    const id = addressId(endpoint);
    if (key) {
      file.compatibleKeys ??= {};
      file.compatibleKeys[id] = this.cipher
        .encryptString(JSON.stringify({ endpoint, key }))
        .toString('base64');
    } else delete file.compatibleKeys?.[id];
    await this.write(file);
    return this.getProviderKeyStatus();
  }

  bindCompatibleKey(baseUrl: string) {
    return withVaultLock(this.filePath, () =>
      this.changeCompatibleKey(compatibleAddress(baseUrl), undefined, true),
    );
  }

  private vertexKey(file: AiVaultFile, mode: VertexAuthMode) {
    const encoded = file.vertexKeys?.[mode];
    if (encoded) return this.decrypt(encoded);
    const legacy = file.providerKeys?.vertex;
    if (!legacy) return;
    const value = this.decrypt(legacy);
    return value.trim().startsWith('{') === (mode === 'service-account') ? value : undefined;
  }

  private async changeVertexKey(mode: VertexAuthMode, key?: string) {
    if (key) {
      this.requireCipher('Vertex AI 인증 정보');
      if (mode === 'service-account') parseVertexServiceAccountJson(key);
      else if (key.startsWith('{')) throw new Error('서비스 계정 JSON 탭에서 파일을 불러오십시오.');
    }
    const file = await this.load();
    if (file.providerKeys?.vertex) {
      try {
        if (this.vertexKey({ providerKeys: file.providerKeys }, mode))
          delete file.providerKeys.vertex;
      } catch {
        // The old slot may belong to the other authentication method.
      }
    }
    if (key) {
      file.vertexKeys ??= {};
      file.vertexKeys[mode] = this.cipher.encryptString(key).toString('base64');
    } else delete file.vertexKeys?.[mode];
    await this.write(file);
    return this.getProviderKeyStatus();
  }

  async readProviderKey(
    provider: AgentProviderKind,
    agent = this.settings?.(),
  ): Promise<string | undefined> {
    const file = await this.load();
    if (!this.cipher.isEncryptionAvailable()) {
      if (
        (provider === 'copilot' && file.copilotOAuth) ||
        file.providerKeys?.[provider] ||
        (provider === 'openai-compat' && file.compatibleKeys) ||
        (provider === 'vertex' && file.vertexKeys)
      )
        throw new Error('보안 저장소를 사용할 수 없어 인증 정보를 읽지 못했습니다.');
      return;
    }
    if (provider === 'openai-compat')
      return this.compatibleKey(file, compatibleAddress(agent?.baseUrl ?? ''));
    if (provider === 'vertex')
      return this.vertexKey(file, agent?.vertexAuthMode ?? 'service-account');
    if (provider === 'copilot' && this.web && file.copilotOAuth) return this.oauthToken();
    return this.singleKey(file, provider);
  }

  private async oauthToken() {
    // GitHub rotates refresh tokens. Read and replace the pair under the same vault lock.
    return withVaultLock(this.filePath, async () => {
      const file = await this.load();
      if (!file.copilotOAuth) return;
      let saved = parseOAuthRecord(this.decrypt(file.copilotOAuth));
      if (!this.oauth || saved.clientId !== this.oauth.clientId)
        throw new Error('로그인에 사용한 GitHub OAuth App의 Client ID를 확인하십시오.');
      if (saved.expiresAt && saved.expiresAt <= Date.now() + 60000 && saved.refreshToken) {
        saved = await this.oauth.renew(saved);
        file.copilotOAuth = this.cipher.encryptString(JSON.stringify(saved)).toString('base64');
        await this.write(file);
        this.verifiedUntil = 0;
      }
      if (saved.expiresAt && saved.expiresAt <= Date.now())
        throw new Error('GitHub 인증이 만료되었습니다. 연결을 해제한 뒤 다시 로그인하십시오.');
      if (this.verifiedUntil <= Date.now()) {
        const login = await this.oauth.user(saved.token);
        if (login !== saved.login)
          throw new Error('GitHub 계정이 변경되었습니다. 연결을 해제한 뒤 다시 로그인하십시오.');
        this.verifiedUntil = Date.now() + 300000;
      }
      return saved.token;
    });
  }

  async assertCopilotDisconnected() {
    const file = await this.load();
    if (file.copilotOAuth || this.singleKey(file, 'copilot'))
      throw new Error('기존 Copilot 연결을 먼저 해제하십시오.');
  }

  async saveCopilotOAuth(account: OAuthRecord, signal: AbortSignal) {
    if (!this.web || !this.oauth || account.clientId !== this.oauth.clientId)
      throw new Error('GitHub OAuth App 설정을 확인하십시오.');
    this.requireCipher('GitHub 인증 정보');
    await withVaultLock(this.filePath, async () => {
      await this.assertCopilotDisconnected();
      const file = await this.load();
      signal.throwIfAborted();
      file.copilotOAuth = this.cipher.encryptString(JSON.stringify(account)).toString('base64');
      await this.write(file);
      this.verifiedUntil = Date.now() + 300000;
    });
  }

  private singleKey(file: AiVaultFile, provider: AgentProviderKind) {
    if (provider === 'copilot' && this.temporaryCopilot) return this.temporaryCopilot;
    const encoded = file.providerKeys?.[provider];
    if (!encoded) return;
    const value = this.decrypt(encoded);
    if (provider === 'copilot' && this.web && value.startsWith('{')) return;
    return value;
  }

  async saveCopilotAccount(account: CopilotAccount) {
    return withVaultLock(this.filePath, async () => {
      await this.assertCopilotDisconnected();
      if (this.web) {
        this.temporaryCopilot = JSON.stringify(account);
        return;
      }
      await this.storeKey('copilot', JSON.stringify(account));
    });
  }

  async setProviderKey(provider: AgentProviderKind, rawKey: string): Promise<AgentKeyStatus> {
    const trimmed = rawKey.trim();
    if (!trimmed) return this.clearProviderKey(provider);
    const agent = this.settings?.();
    return withVaultLock(this.filePath, async () => {
      if (provider === 'copilot' && !trimmed.startsWith('github_pat_'))
        throw new Error('Copilot Requests 권한을 가진 GitHub 개인용 세분화 토큰을 입력하십시오.');
      if (provider === 'copilot') {
        const file = await this.load();
        if (file.copilotOAuth || savedCopilotAccount(this.singleKey(file, provider)))
          throw new Error('GitHub 연결을 먼저 해제하십시오.');
      }
      return this.storeKey(provider, trimmed, agent);
    });
  }

  private async storeKey(provider: AgentProviderKind, trimmed: string, agent?: AgentSettings) {
    this.requireCipher('API 키');
    if (provider === 'openai-compat')
      return this.changeCompatibleKey(compatibleAddress(agent?.baseUrl ?? ''), trimmed);
    if (provider === 'vertex')
      return this.changeVertexKey(agent?.vertexAuthMode ?? 'service-account', trimmed);
    const file = await this.load();
    file.providerKeys = {
      ...(file.providerKeys ?? {}),
      [provider]: this.cipher.encryptString(trimmed).toString('base64'),
    };
    await this.write(file);
    return this.getProviderKeyStatus();
  }

  async clearProviderKey(provider: AgentProviderKind): Promise<AgentKeyStatus> {
    const agent = this.settings?.();
    return withVaultLock(this.filePath, async () => {
      if (provider === 'vertex')
        return this.changeVertexKey(agent?.vertexAuthMode ?? 'service-account');
      if (provider === 'openai-compat')
        return this.changeCompatibleKey(compatibleAddress(agent?.baseUrl ?? ''));
      const file = await this.load();
      if (provider === 'copilot') {
        let account: CopilotAccount | undefined;
        this.requireCipher('GitHub 인증 정보');
        try {
          account = savedCopilotAccount(this.singleKey(file, provider));
        } catch {
          // Explicit removal can still discard an unreadable local record.
        }
        if (account) await removeCopilotAccount(account, this.copilotPrefix);
        this.temporaryCopilot = undefined;
        if (file.copilotOAuth) {
          delete file.copilotOAuth;
          this.verifiedUntil = 0;
          await this.write(file);
        }
      }
      if (file.providerKeys && provider in file.providerKeys) {
        const next = { ...file.providerKeys };
        delete next[provider];
        file.providerKeys = Object.keys(next).length ? next : undefined;
        await this.write(file);
      }
      return this.getProviderKeyStatus();
    });
  }

  async getProviderKeyStatus(): Promise<AgentKeyStatus> {
    const secureStorageAvailable = this.cipher.isEncryptionAvailable();
    const stored: Record<AgentProviderKind, boolean> = {
      'openai-compat': false,
      gemini: false,
      vertex: false,
      copilot: false,
      anthropic: false,
    };
    const previews: Record<AgentProviderKind, string> = {
      'openai-compat': '',
      gemini: '',
      vertex: '',
      copilot: '',
      anthropic: '',
    };
    const compatiblePreviews: Record<string, string> = {};
    const unreadable = new Set<AgentProviderKind>();
    let unboundKeyPreview: string | undefined;
    let vertexApiKeyPreview: string | undefined;
    let vertexAccount: AgentKeyStatus['vertexAccount'];
    let copilotAccount: AgentKeyStatus['copilotAccount'];
    const agent = this.settings?.();
    const file = await this.load();
    function inspect(provider: AgentProviderKind, read: () => void) {
      if (!secureStorageAvailable) return;
      try {
        read();
      } catch {
        unreadable.add(provider);
      }
    }
    const encoded = Object.values(file.compatibleKeys ?? {});
    const legacy = file.providerKeys?.['openai-compat'];
    if (legacy && this.web) encoded.unshift(legacy);
    if (legacy && !this.web)
      inspect('openai-compat', () => {
        unboundKeyPreview = maskMcpToken(this.decrypt(legacy));
      });
    for (const item of encoded)
      inspect('openai-compat', () => {
        const binding = JSON.parse(this.decrypt(item)) as { endpoint: string; key: string };
        const address = compatibleAddress(binding.endpoint);
        if (address) compatiblePreviews[address] = maskMcpToken(binding.key);
      });
    previews['openai-compat'] = compatiblePreviews[compatibleAddress(agent?.baseUrl ?? '')] ?? '';
    inspect('vertex', () => {
      const json = this.vertexKey(file, 'service-account');
      if (!json) return;
      const { projectId, clientEmail } = parseVertexServiceAccountJson(json);
      vertexAccount = { projectId, clientEmail };
      if (agent?.vertexAuthMode !== 'api-key') previews.vertex = clientEmail;
    });
    inspect('vertex', () => {
      const key = this.vertexKey(file, 'api-key');
      if (!key) return;
      vertexApiKeyPreview = maskMcpToken(key);
      if (agent?.vertexAuthMode === 'api-key') previews.vertex = vertexApiKeyPreview;
    });
    for (const provider of AGENT_PROVIDERS) {
      if (provider !== 'openai-compat' && provider !== 'vertex')
        inspect(provider, () => {
          if (provider === 'copilot' && this.web && file.copilotOAuth) {
            const { login } = parseOAuthRecord(this.decrypt(file.copilotOAuth));
            copilotAccount = { login, temporary: false };
            previews.copilot = login;
            return;
          }
          const key = this.singleKey(file, provider);
          if (!key) return;
          const account = provider === 'copilot' ? savedCopilotAccount(key) : undefined;
          if (account) copilotAccount = { login: account.login, temporary: account.temporary };
          previews[provider] = account?.login ?? maskMcpToken(key);
        });
      stored[provider] = !!previews[provider];
    }
    return {
      stored,
      previews,
      compatiblePreviews,
      unboundKeyPreview,
      vertexApiKeyPreview,
      vertexAccount,
      copilotAccount,
      ...(this.web ? { copilotLoginPersistence: Boolean(this.oauth?.clientId) } : {}),
      secureStorageAvailable,
      ...(unreadable.size ? { unreadable: [...unreadable] } : {}),
    };
  }
}
