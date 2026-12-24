import { safeStorage } from 'electron';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { maskMcpToken } from '../../src/core/ai/mcpConfig';
import { atomicWrite } from './fsUtils';

type Cipher = Pick<typeof safeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>;

/** `mcpToken`은 운영체제 보안 저장소로 암호화한 base64 */
type AiVaultFile = {
  mcpToken?: string;
};

export type AiKeyVaultStatus = {
  tokenStored: boolean;
  tokenPreview: string;
  secureStorageAvailable: boolean;
};

function readVaultFile(text: string): AiVaultFile {
  const value = JSON.parse(text) as Partial<AiVaultFile>;
  return {
    ...(typeof value.mcpToken === 'string' && value.mcpToken ? { mcpToken: value.mcpToken } : {}),
  };
}

export class AiKeyVault {
  private readonly filePath: string;

  constructor(
    userDataDirectory: string,
    private readonly cipher: Cipher = safeStorage,
  ) {
    this.filePath = path.join(userDataDirectory, 'ai-keys.vault');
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

  private requireCipher(): void {
    if (!this.cipher.isEncryptionAvailable()) {
      throw new Error('운영체제 보안 저장소를 사용할 수 없어 MCP 토큰을 저장하지 않았습니다.');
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
    this.requireCipher();
    const token = randomBytes(32).toString('hex');
    const file = await this.load();
    file.mcpToken = this.cipher.encryptString(token).toString('base64');
    await this.write(file);
    return token;
  }
}
