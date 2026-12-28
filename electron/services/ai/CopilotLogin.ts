import { mkdtemp, rm, statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CopilotLoginAction, CopilotLoginState } from '../../../src/core/ai/types';
import { createCopilotClient, type CopilotAccount } from './CopilotProvider';
import type { AiKeyVault } from '../AiKeyVault';
import type { DeviceGrant } from './CopilotOAuth';

type Client = Awaited<ReturnType<typeof createCopilotClient>>;
type Step = Awaited<ReturnType<Client['rpc']['account']['authenticate']['advance']>>;
export type LoginOwner = { sid: string; tab: string };
type PersistentLogin = {
  id: string;
  owner: LoginOwner;
  controller: AbortController;
  timer?: NodeJS.Timeout;
  grant?: DeviceGrant;
  polling?: boolean;
};
type Pending = {
  id: string;
  owner?: LoginOwner;
  dir: string;
  client: Client;
  flow: { flowId: string };
  state: CopilotLoginState;
  ready?: CopilotAccount;
  timer: NodeJS.Timeout;
  error?: string;
};

const failed =
  'GitHub 로그인에 실패했습니다. 네트워크와 Copilot 이용 권한을 확인한 뒤 다시 시도하십시오.';
async function memoryOnly(directory: string) {
  // Docker mounts /tmp as tmpfs. Never opt into file credentials on a persistent volume.
  return process.platform === 'linux' && (await statfs(directory)).type === 0x01021994;
}
const expired = 'GitHub 인증 시간이 만료되었습니다. 다시 로그인하십시오.';

async function discard(dir: string) {
  await rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined);
}

export class CopilotLogin {
  private pending?: Pending;
  private persistent?: PersistentLogin;
  private starting = false;
  constructor(
    private readonly vault: AiKeyVault,
    private readonly create = createCopilotClient,
    private readonly isMemoryOnly = memoryOnly,
  ) {}

  async handle(
    action: CopilotLoginAction,
    id: string,
    owner?: LoginOwner,
  ): Promise<CopilotLoginState> {
    if (action === 'start' || action === 'start-persistent') {
      if (this.starting || this.pending || this.persistent)
        throw new Error('이미 GitHub 로그인을 진행 중입니다.');
      if (action === 'start') return this.start(id, owner);
      if (!owner || !this.vault.web || !this.vault.oauth)
        throw new Error('서버의 GitHub OAuth App 설정을 확인하십시오.');
      const flow: PersistentLogin = { id, owner, controller: new AbortController() };
      this.persistent = flow;
      try {
        await this.vault.assertCopilotDisconnected();
        flow.grant = await this.vault.oauth.begin(flow.controller.signal);
        if (this.persistent !== flow) throw new Error(expired);
        const { code, expiresAt } = flow.grant;
        flow.timer = setTimeout(() => this.cancelPersistent(flow), expiresAt - Date.now());
        flow.timer.unref();
        return { kind: 'waiting', code, expiresAt };
      } catch (error) {
        this.cancelPersistent(flow);
        throw error;
      }
    }
    const flow = this.persistent;
    if (flow && flow.id === id && flow.owner.sid === owner?.sid && flow.owner.tab === owner.tab) {
      if (action === 'cancel') {
        this.cancelPersistent(flow);
        return { kind: 'cancelled' };
      }
      const { grant } = flow;
      if (action !== 'poll' || !grant || !this.vault.oauth) throw new Error(expired);
      if (Date.now() >= grant.expiresAt) {
        this.cancelPersistent(flow);
        throw new Error(expired);
      }
      const waiting = { kind: 'waiting', code: grant.code, expiresAt: grant.expiresAt } as const;
      if (flow.polling) return waiting;
      flow.polling = true;
      try {
        const account = await this.vault.oauth.poll(grant, flow.controller.signal);
        if (this.persistent !== flow || Date.now() >= grant.expiresAt) throw new Error(expired);
        if (!account) return waiting;
        await this.vault.saveCopilotOAuth(account, flow.controller.signal);
        this.cancelPersistent(flow);
        return { kind: 'complete' };
      } catch (error) {
        this.cancelPersistent(flow);
        throw error;
      } finally {
        flow.polling = false;
      }
    }
    const p = this.pending;
    if (!p || id !== p.id || owner?.sid !== p.owner?.sid || owner?.tab !== p.owner?.tab) {
      if (action === 'cancel') return { kind: 'cancelled' };
      throw new Error(expired);
    }
    if (action === 'cancel' || p.error) {
      await this.close(p, false);
      if (action !== 'cancel') throw new Error(p.error);
      return { kind: 'cancelled' };
    }
    if (action === 'allow-temporary') {
      if (p.state.kind !== 'consent' || !this.vault.web)
        throw new Error('임시 저장을 요청하지 않았습니다.');
      this.advance(p, true);
    }
    if (p.ready) {
      const account = p.ready;
      await this.close(p, true);
      try {
        await this.vault.saveCopilotAccount(account);
      } catch (error) {
        await discard(p.dir);
        throw error;
      }
      return { kind: 'complete' };
    }
    return p.state;
  }

  private cancelPersistent(flow: PersistentLogin) {
    if (this.persistent !== flow) return;
    this.persistent = undefined;
    clearTimeout(flow.timer);
    flow.controller.abort();
  }

  async stopIfOwnerInvalid(valid: (owner: string) => boolean) {
    if (this.persistent && !valid(this.persistent.owner.sid))
      this.cancelPersistent(this.persistent);
    if (this.pending?.owner && !valid(this.pending.owner.sid))
      await this.close(this.pending, false);
  }

  private async start(id: string, owner?: LoginOwner): Promise<CopilotLoginState> {
    this.starting = true;
    let dir: string | undefined;
    let client: Client | undefined;
    try {
      await this.vault.assertCopilotDisconnected();
      dir = await mkdtemp(this.vault.copilotPrefix);
      client = await this.create({ directory: dir, temporary: this.vault.web }, dir);
      await client.start();
      const auth = client.rpc.account.authenticate;
      const flow = await auth.begin({ kind: 'gitHub', method: 'device-code' });
      const code = await auth.advance(flow);
      if (code.kind === 'failed') {
        console.error(
          `[copilot-login] device flow failed (${code.reason}): ${code.message ?? 'unknown'}`,
        );
      }
      if (
        code.kind !== 'device-code' ||
        !/^https:\/\/github\.com\/login\/device\/?$/i.test(code.verificationUri) ||
        !/^[A-Z0-9-]{4,32}$/i.test(code.userCode) ||
        !Number.isFinite(code.expiresIn) ||
        code.expiresIn <= 0
      )
        throw new Error(failed);
      const ms = Math.min(code.expiresIn, 900) * 1000;
      const state: CopilotLoginState = {
        kind: 'waiting',
        code: code.userCode,
        expiresAt: Date.now() + ms,
      };
      const p: Pending = {
        id,
        owner,
        client,
        dir,
        flow,
        state,
        timer: setTimeout(() => void this.close(p, false), ms),
      };
      p.timer.unref();
      this.pending = p;
      this.advance(p, false);
      return state;
    } catch (error) {
      if (error instanceof Error && error.message !== failed) {
        console.error('[copilot-login] start failed:', error.message);
      }
      await client?.stop().catch(() => undefined);
      if (dir) await discard(dir);
      throw new Error(failed);
    } finally {
      this.starting = false;
    }
  }

  // The SDK polls GitHub itself; renderer polls only read this flow's state.
  private advance(p: Pending, consent: boolean) {
    if (consent) p.state = { kind: 'waiting', code: '', expiresAt: Date.now() + 60000 };
    void p.client.rpc.account.authenticate
      .advance({ ...p.flow, ...(consent ? { allowPlaintext: true } : {}) })
      .then((step) => this.receive(p, step, consent))
      .catch((error: unknown) => {
        console.error(
          '[copilot-login] advance failed:',
          error instanceof Error ? error.message : String(error),
        );
        p.error = failed;
      });
  }

  private async receive(p: Pending, step: Step, consent: boolean) {
    if (this.pending !== p) return;
    if (step.kind === 'plaintext-consent-required') {
      if (!this.vault.web)
        p.error =
          'Windows 자격 증명 관리자에 GitHub 로그인 정보를 저장하지 못했습니다. 자격 증명 관리자 설정을 확인하거나 개인 토큰으로 연결하십시오.';
      else if (consent || !(await this.isMemoryOnly(p.dir)))
        p.error =
          'GitHub 로그인 정보를 임시 저장하지 못했습니다. Docker의 /tmp 메모리 설정을 확인하거나 개인 토큰으로 연결하십시오.';
      else p.state = { kind: 'consent' };
    } else if (
      step.kind === 'completed' &&
      step.account.kind === 'gitHub' &&
      step.account.login &&
      step.account.accountId &&
      step.account.supportsInference
    ) {
      const { login, accountId } = step.account;
      p.ready = { login, accountId, directory: p.dir, temporary: this.vault.web };
    } else {
      if (step.kind === 'failed' && step.reason !== 'cancelled') {
        console.error(`[copilot-login] auth failed (${step.reason}): ${step.message ?? 'unknown'}`);
      }
      p.error =
        step.kind === 'failed' && step.reason === 'cancelled'
          ? 'GitHub 로그인이 취소되었습니다.'
          : failed;
    }
  }

  private async close(p: Pending, keep: boolean) {
    if (this.pending !== p) return;
    this.pending = undefined;
    clearTimeout(p.timer);
    if (!keep) await p.client.rpc.account.authenticate.cancel(p.flow).catch(() => undefined);
    await p.client.stop().catch(() => undefined);
    if (!keep) await discard(p.dir);
  }
}

export function copilotPrefix(userData: string, web: boolean) {
  return path.join(web ? tmpdir() : userData, 'nai-rice-github-');
}

export async function removeCopilotAccount(account: CopilotAccount, prefix: string) {
  if (
    path.dirname(account.directory) !== path.dirname(prefix) ||
    !path.basename(account.directory).startsWith(path.basename(prefix))
  )
    throw new Error('Copilot 저장 위치를 확인하십시오.');
  const client = await createCopilotClient(account, account.directory);
  try {
    await client.start();
    const accounts = await client.rpc.account.list();
    if (accounts.some((a) => a.kind === 'gitHub' && a.accountId === account.accountId))
      await client.rpc.account.logout({ accountId: account.accountId });
  } finally {
    await client.stop().catch(() => undefined);
  }
  await discard(account.directory);
}
