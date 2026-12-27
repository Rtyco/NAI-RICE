import type { TokenCipher } from './TokenVault';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseVertexServiceAccountJson } from '../../src/core/ai/agentSecurity';
import { maskMcpToken } from '../../src/core/ai/mcpConfig';
import type { AgentKeyStatus, AgentProviderKind } from '../../src/core/ai/types';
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
    ...(Object.keys(providerKeys).length ? { providerKeys } : {}),
  };
}

export class AiKeyVault {
  private readonly filePath: string;
  readonly copilotPrefix: string;
  private temporaryCopilot?: string;
  get web() {
    return this.compatibleEndpoint !== undefined;
  }

  constructor(
    userDataDirectory: string,
    private readonly cipher: TokenCipher,
    private readonly compatibleEndpoint?: () => string,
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
    const existing = await this.readMcpToken();
    if (existing) return existing;
    return this.regenerateMcpToken();
  }

  async regenerateMcpToken(): Promise<string> {
    this.requireCipher('MCP 토큰');
    const token = randomBytes(32).toString('hex');
    const file = await this.load();
    file.mcpToken = this.cipher.encryptString(token).toString('base64');
    await this.write(file);
    return token;
  }

  async readProviderKey(provider: AgentProviderKind): Promise<string | undefined> {
    if (!this.cipher.isEncryptionAvailable()) return undefined;
    const file = await this.load();
    if (provider === 'copilot' && this.temporaryCopilot) return this.temporaryCopilot;
    const encoded = file.providerKeys?.[provider];
    if (!encoded) return undefined;
    try {
      const value = this.cipher.decryptString(Buffer.from(encoded, 'base64'));
      if (provider === 'copilot' && this.web && value.startsWith('{')) return undefined;
      if (provider !== 'openai-compat' || !this.compatibleEndpoint) return value;
      const binding = JSON.parse(value) as { endpoint: string; key: string };
      return binding.endpoint === this.compatibleEndpoint() ? binding.key : undefined;
    } catch {
      return undefined;
    }
  }

  async saveCopilotAccount(account: CopilotAccount) {
    if (await this.readProviderKey('copilot'))
      throw new Error('기존 Copilot 연결을 먼저 해제하십시오.');
    if (this.web) {
      this.temporaryCopilot = JSON.stringify(account);
      return;
    }
    await this.storeKey('copilot', JSON.stringify(account));
  }

  async setProviderKey(provider: AgentProviderKind, rawKey: string): Promise<AgentKeyStatus> {
    const trimmed = rawKey.trim();
    if (!trimmed) return this.clearProviderKey(provider);
    if (provider === 'copilot' && !trimmed.startsWith('github_pat_'))
      throw new Error('Copilot Requests 권한을 가진 GitHub 개인용 세분화 토큰을 입력하십시오.');
    if (provider === 'copilot' && savedCopilotAccount(await this.readProviderKey(provider)))
      throw new Error('GitHub 연결을 먼저 해제하십시오.');
    return this.storeKey(provider, trimmed);
  }

  private async storeKey(provider: AgentProviderKind, trimmed: string) {
    this.requireCipher('API 키');
    const value =
      provider === 'openai-compat' && this.compatibleEndpoint
        ? JSON.stringify({ endpoint: this.compatibleEndpoint(), key: trimmed })
        : trimmed;
    const file = await this.load();
    file.providerKeys = {
      ...(file.providerKeys ?? {}),
      [provider]: this.cipher.encryptString(value).toString('base64'),
    };
    await this.write(file);
    return this.getProviderKeyStatus();
  }

  async clearProviderKey(provider: AgentProviderKind): Promise<AgentKeyStatus> {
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
    let copilotAccount: AgentKeyStatus['copilotAccount'];
    let vertexAccount: AgentKeyStatus['vertexAccount'];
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
      if (provider === 'vertex' && key && key.trim().startsWith('{')) {
        try {
          const parsed = parseVertexServiceAccountJson(key);
          vertexAccount = { projectId: parsed.projectId, clientEmail: parsed.clientEmail };
          previews[provider] = parsed.clientEmail;
          continue;
        } catch {
          // JSON 형식이 아니면 일반 API 키로 마스킹한다.
        }
      }
      previews[provider] = key ? maskMcpToken(key) : '';
    }
    return {
      stored,
      previews,
      ...(copilotAccount ? { copilotAccount } : {}),
      ...(vertexAccount ? { vertexAccount } : {}),
      secureStorageAvailable,
    };
  }
}
