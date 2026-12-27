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
  mcpToken?: string;
  compatibleKeys?: Record<string, string>;
  vertexKeys?: Partial<Record<VertexAuthMode, string>>;
  providerKeys?: Partial<Record<AgentProviderKind, string>>;
};

export type AiKeyVaultStatus = {
  tokenStored: boolean;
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

  constructor(
    userDataDirectory: string,
    private readonly cipher: TokenCipher,
    private readonly settings?: () => AgentSettings,
    readonly web = false,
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
    if (!this.cipher.isEncryptionAvailable()) return undefined;
    const file = await this.load();
    if (!file.mcpToken) return undefined;
    try {
      return this.cipher.decryptString(Buffer.from(file.mcpToken, 'base64'));
    } catch {
      return undefined;
    }
  }

  async getStatus(): Promise<AiKeyVaultStatus> {
    const secureStorageAvailable = this.cipher.isEncryptionAvailable();
    const token = await this.readMcpToken();
    return {
      tokenStored: Boolean(token),
      tokenPreview: token ? maskMcpToken(token) : '',
      secureStorageAvailable,
    };
  }

  async ensureMcpToken(): Promise<string> {
    return withVaultLock(this.filePath, async () => {
      const existing = await this.readMcpToken();
      if (existing) return existing;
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
    return this.cipher.decryptString(Buffer.from(encoded, 'base64'));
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
    } else if (
      this.web &&
      legacy &&
      this.compatibleKey({ providerKeys: file.providerKeys }, endpoint)
    ) {
      delete file.providerKeys?.['openai-compat'];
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
    if (file.providerKeys?.vertex && this.vertexKey({ providerKeys: file.providerKeys }, mode))
      delete file.providerKeys.vertex;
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
    if (!this.cipher.isEncryptionAvailable()) return undefined;
    const file = await this.load();
    if (provider === 'copilot' && this.temporaryCopilot) return this.temporaryCopilot;
    if (provider === 'openai-compat')
      return this.compatibleKey(file, compatibleAddress(agent?.baseUrl ?? ''));
    if (provider === 'vertex')
      return this.vertexKey(file, agent?.vertexAuthMode ?? 'service-account');
    const encoded = file.providerKeys?.[provider];
    if (!encoded) return undefined;
    try {
      const value = this.cipher.decryptString(Buffer.from(encoded, 'base64'));
      if (provider === 'copilot' && this.web && value.startsWith('{')) return undefined;
      return value;
    } catch {
      return undefined;
    }
  }

  async saveCopilotAccount(account: CopilotAccount) {
    return withVaultLock(this.filePath, async () => {
      if (await this.readProviderKey('copilot'))
        throw new Error('기존 Copilot 연결을 먼저 해제하십시오.');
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
      if (provider === 'copilot' && savedCopilotAccount(await this.readProviderKey(provider)))
        throw new Error('GitHub 연결을 먼저 해제하십시오.');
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
        const account = savedCopilotAccount(await this.readProviderKey(provider));
        if (account) await removeCopilotAccount(account, this.copilotPrefix);
        this.temporaryCopilot = undefined;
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
    let unboundKeyPreview: string | undefined;
    if (secureStorageAvailable) {
      const file = await this.load();
      const encoded = Object.values(file.compatibleKeys ?? {});
      const legacy = file.providerKeys?.['openai-compat'];
      if (legacy && this.web) encoded.unshift(legacy);
      if (legacy && !this.web) unboundKeyPreview = maskMcpToken(this.decrypt(legacy));
      for (const item of encoded) {
        const binding = JSON.parse(this.decrypt(item)) as { endpoint: string; key: string };
        const address = compatibleAddress(binding.endpoint);
        if (address) compatiblePreviews[address] = maskMcpToken(binding.key);
      }
    }
    let copilotAccount: AgentKeyStatus['copilotAccount'];
    let vertexAccount: AgentKeyStatus['vertexAccount'];
    let vertexApiKeyPreview: string | undefined;
    if (secureStorageAvailable) {
      const file = await this.load();
      const json = this.vertexKey(file, 'service-account');
      if (json) {
        const parsed = parseVertexServiceAccountJson(json);
        vertexAccount = { projectId: parsed.projectId, clientEmail: parsed.clientEmail };
      }
      const apiKey = this.vertexKey(file, 'api-key');
      if (apiKey) vertexApiKeyPreview = maskMcpToken(apiKey);
    }
    for (const provider of AGENT_PROVIDERS) {
      const key = await this.readProviderKey(provider);
      stored[provider] = Boolean(key);
      if (provider === 'copilot') {
        const account = savedCopilotAccount(key);
        if (account) {
          const { login, temporary } = account;
          copilotAccount = { login, temporary };
          previews[provider] = login;
          continue;
        }
      }
      previews[provider] =
        provider === 'vertex' && key?.startsWith('{')
          ? (vertexAccount?.clientEmail ?? '')
          : key
            ? maskMcpToken(key)
            : '';
    }
    return {
      stored,
      compatiblePreviews,
      unboundKeyPreview,
      previews,
      ...(copilotAccount ? { copilotAccount } : {}),
      vertexApiKeyPreview,
      ...(vertexAccount ? { vertexAccount } : {}),
      secureStorageAvailable,
    };
  }
}
