import { updateProfiles } from '../../src/core/ai/responseSettings';
import type { CardResult } from '../../src/shared/webRisu';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AccountService } from '../../electron/services/AccountService';
import { GenerationRequests } from '../../electron/services/GenerationRequests';
import { createProject } from '../../src/core/model/defaults';
import { toQueueView } from '../../src/core/jobs/QueueView';
import type { AgentSessionState } from '../../src/core/ai/types';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeProxyUserHeader } from '../../src/server/AuthManager';
import { isPrivateOrLoopbackAddress } from '../../src/server/HttpServer';
import { createWebServer } from '../../src/server/index';
import { NodeAesCipher } from '../../src/server/NodeAesCipher';
import { ServerShell } from '../../src/server/ServerShell';
import { WorkspaceLock } from '../../src/server/WorkspaceLock';
import { TokenVault } from '../../electron/services/TokenVault';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('NodeAesCipher & TokenVault', () => {
  it('encrypts, persists keyfile, decrypts, and rejects tampered data', async () => {
    const dir = await makeTempDir('nai-cipher-');
    const keyFile = path.join(dir, '.vault-key');
    const cipher1 = new NodeAesCipher({ keyFile });
    expect(cipher1.isEncryptionAvailable()).toBe(true);

    const vault1 = new TokenVault(dir, cipher1);
    const id = await vault1.add('계정 A', 'pst-secret-token-123');
    expect(await vault1.read(id)).toBe('pst-secret-token-123');

    // Re-open with the persisted key file.
    const cipher2 = new NodeAesCipher({ keyFile });
    const vault2 = new TokenVault(dir, cipher2);
    expect(await vault2.read(id)).toBe('pst-secret-token-123');

    // Tampered ciphertext must fail authentication tag check.
    const encrypted = cipher1.encryptString('hello-world');
    encrypted[encrypted.length - 1] ^= 0xff;
    expect(() => cipher1.decryptString(encrypted)).toThrow();

    // Wrong key must fail.
    const wrongCipher = new NodeAesCipher({ key: 'completely-different-key-value' });
    expect(() => wrongCipher.decryptString(cipher1.encryptString('secret'))).toThrow();
  });
});

describe('ServerShell', () => {
  it('moves deleted folders into workspace .trash and empties them', async () => {
    const workspace = await makeTempDir('nai-shell-');
    const outside = await makeTempDir('nai-outside-');
    const shell = new ServerShell(workspace);

    const target = path.join(workspace, 'projects', 'p1');
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(path.join(target, 'sample.bin'), Buffer.alloc(4096, 1));

    await shell.trashItem(target);
    expect(await fs.stat(target).catch(() => null)).toBeNull();
    expect(await shell.trashBytes()).toBeGreaterThanOrEqual(4096);

    const freed = await shell.emptyTrash();
    expect(freed).toBeGreaterThanOrEqual(4096);
    expect(await shell.trashBytes()).toBe(0);

    // Must refuse trashing paths outside workspace.
    await expect(shell.trashItem(outside)).rejects.toThrow();
  });
});

describe('WorkspaceLock', () => {
  it('warns when another runtime recently locked the same workspace', async () => {
    const workspace = await makeTempDir('nai-lock-');
    const desktopLock = new WorkspaceLock(workspace, 'electron');
    expect(await desktopLock.acquire()).toBeUndefined();

    const dockerLock = new WorkspaceLock(workspace, 'web');
    const notice = await dockerLock.acquire();
    expect(notice).toContain('Windows 데스크톱 앱');

    await dockerLock.release();
    await desktopLock.release();
  });
});

describe('WebHttpServer security & RPC', () => {
  const runningStops: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (runningStops.length) {
      await runningStops.pop()!();
    }
  });

  async function bootTestServer(
    overrides: Partial<Parameters<typeof createWebServer>[0]> = {},
    existingRoot?: string,
  ) {
    const root = existingRoot ?? (await makeTempDir('nai-web-'));
    const workspaceDir = path.join(root, 'workspace');
    const stateDir = path.join(root, 'state');
    const rendererDir = path.join(root, 'renderer');
    await fs.mkdir(rendererDir, { recursive: true });
    await fs.writeFile(path.join(rendererDir, 'index.html'), '<!doctype html><title>NAI</title>');

    const server = await createWebServer({
      host: '127.0.0.1',
      port: 0,
      workspaceDir,
      stateDir,
      rendererDir,
      secureCookie: false,
      trustProxy: false,
      version: '1.2.1-test',
      ...overrides,
    });
    runningStops.push(server.stop);
    const baseUrl = `http://127.0.0.1:${server.httpServer.port}`;
    return { root, baseUrl, workspaceDir, stateDir, server };
  }

  function extractCookie(response: Response): string {
    const raw = response.headers.get('set-cookie') ?? '';
    return raw.split(';')[0] ?? '';
  }

  it('blocks unauthenticated requests, cross-origin mutations, and enforces password setup & lockout', async () => {
    const { baseUrl } = await bootTestServer();

    // Static shell has strict security headers.
    const indexRes = await fetch(`${baseUrl}/`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get('x-frame-options')).toBe('DENY');
    expect(indexRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(indexRes.headers.get('content-security-policy')).toContain("default-src 'self'");

    // Unauthenticated API & media are blocked.
    const unauthRpc = await fetch(`${baseUrl}/api/rpc/library:load`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
      body: '{}',
    });
    expect(unauthRpc.status).toBe(401);

    const unauthMedia = await fetch(`${baseUrl}/api/media/projects/foo/bar.png`);
    expect(unauthMedia.status).toBe(401);

    // Missing custom client header or cross-origin POST is rejected (CSRF defense).
    const missingHeader = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'strong-password-123' }),
    });
    expect(missingHeader.status).toBe(403);

    const crossOrigin = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NAI-RICE-Client': '1',
        Origin: 'https://attacker.example',
      },
      body: JSON.stringify({ password: 'strong-password-123' }),
    });
    expect(crossOrigin.status).toBe(403);

    // Short password rejected.
    const shortRes = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
      body: JSON.stringify({ password: '123' }),
    });
    expect(shortRes.status).toBe(400);

    // First-run setup succeeds and issues HttpOnly SameSite=Strict cookie.
    const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
      body: JSON.stringify({ password: 'strong-password-123' }),
    });
    expect(setupRes.status).toBe(200);
    const setCookie = setupRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');

    // Second setup attempt must fail.
    const setupAgain = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
      body: JSON.stringify({ password: 'another-password-123' }),
    });
    expect(setupAgain.status).toBe(400);

    // 5 consecutive failed logins trigger 429 lockout.
    for (let i = 0; i < 4; i += 1) {
      const bad = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
        body: JSON.stringify({ password: 'wrong-password' }),
      });
      expect(bad.status).toBe(401);
    }
    const locked = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
      body: JSON.stringify({ password: 'wrong-password' }),
    });
    expect(locked.status).toBe(429);
    const retryAfter = Number(locked.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(10);
  });

  it('supports Tailscale-only auth with fail-closed header check and optional user allowlist', async () => {
    const { baseUrl } = await bootTestServer({
      trustProxy: true,
      authMode: 'tailscale',
      allowedTailscaleUser: 'owner@example.com',
    });

    // Without Tailscale header (e.g. Funnel or direct access), fails closed with 401.
    const statusNoHeader = await fetch(`${baseUrl}/api/auth/status`);
    expect(await statusNoHeader.json()).toEqual({
      mode: 'tailscale',
      initialized: true,
      authenticated: false,
    });
    const rpcNoHeader = await fetch(`${baseUrl}/api/rpc/app:version`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
      body: '{}',
    });
    expect(rpcNoHeader.status).toBe(401);

    // Wrong Tailscale user is rejected.
    const rpcWrongUser = await fetch(`${baseUrl}/api/rpc/app:version`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NAI-RICE-Client': '1',
        'Tailscale-User-Login': 'other@example.com',
      },
      body: '{}',
    });
    expect(rpcWrongUser.status).toBe(401);

    // Matching Tailscale user authenticates immediately without password login.
    const statusOk = await fetch(`${baseUrl}/api/auth/status`, {
      headers: { 'Tailscale-User-Login': 'OWNER@example.com' },
    });
    expect(await statusOk.json()).toEqual({
      mode: 'tailscale',
      initialized: true,
      authenticated: true,
      agentAvailable: false,
      risuAvailable: true,
      tailscaleUser: 'OWNER@example.com',
    });
    const rpcOk = await fetch(`${baseUrl}/api/rpc/app:version`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NAI-RICE-Client': '1',
        'Tailscale-User-Login': 'owner@example.com',
      },
      body: '{}',
    });
    expect(rpcOk.status).toBe(200);
  });

  it('allows 4-char PIN, persists sessions across restart, and reacts immediately to auth.json removal', async () => {
    const first = await bootTestServer();
    const setupRes = await fetch(`${first.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
      body: JSON.stringify({ password: '1234' }),
    });
    expect(setupRes.status).toBe(200);
    const cookie = extractCookie(setupRes);
    await first.server.stop();

    // Restart server on the same stateDir: persisted session must remain valid.
    const second = await bootTestServer({}, first.root);
    const afterRestart = await fetch(`${second.baseUrl}/api/rpc/app:version`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NAI-RICE-Client': '1',
        Cookie: cookie,
      },
      body: '{}',
    });
    expect(afterRestart.status).toBe(200);

    // Deleting auth.json (as done by PC app reset) immediately clears password & sessions.
    await fs.rm(path.join(second.stateDir, 'auth.json'), { force: true });
    const statusAfterReset = (await (
      await fetch(`${second.baseUrl}/api/auth/status`, { headers: { Cookie: cookie } })
    ).json()) as { initialized: boolean; authenticated: boolean };
    expect(statusAfterReset.initialized).toBe(false);
    expect(statusAfterReset.authenticated).toBe(false);
  });

  it('supports reverse proxy header auth (Authelia / Cloudflare Access) with fail-closed validation', async () => {
    expect(normalizeProxyUserHeader('Remote-User')).toBe('remote-user');
    expect(() => normalizeProxyUserHeader('User-Agent')).toThrow();
    expect(() => normalizeProxyUserHeader('bad header!')).toThrow();
    expect(isPrivateOrLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isPrivateOrLoopbackAddress('::ffff:172.18.0.1')).toBe(true);
    expect(isPrivateOrLoopbackAddress('192.168.1.10')).toBe(true);
    expect(isPrivateOrLoopbackAddress('8.8.8.8')).toBe(false);

    const { baseUrl } = await bootTestServer({
      trustProxy: true,
      authMode: 'proxy',
      proxyUserHeader: 'Cf-Access-Authenticated-User-Email',
      allowedUser: 'admin@example.com',
    });

    // Missing header fails closed with 401.
    const noHeader = await fetch(`${baseUrl}/api/rpc/app:version`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
      body: '{}',
    });
    expect(noHeader.status).toBe(401);

    // Non-matching user rejected.
    const wrongUser = await fetch(`${baseUrl}/api/rpc/app:version`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NAI-RICE-Client': '1',
        'Cf-Access-Authenticated-User-Email': 'guest@example.com',
      },
      body: '{}',
    });
    expect(wrongUser.status).toBe(401);

    // Valid proxy user authenticates cleanly and reports proxy mode.
    const statusRes = await fetch(`${baseUrl}/api/auth/status`, {
      headers: { 'Cf-Access-Authenticated-User-Email': 'ADMIN@example.com' },
    });
    expect(await statusRes.json()).toEqual({
      mode: 'proxy',
      initialized: true,
      authenticated: true,
      agentAvailable: false,
      risuAvailable: true,
      proxyUser: 'ADMIN@example.com',
    });
    const okRpc = await fetch(`${baseUrl}/api/rpc/app:version`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NAI-RICE-Client': '1',
        'Cf-Access-Authenticated-User-Email': 'admin@example.com',
      },
      body: '{}',
    });
    expect(okRpc.status).toBe(200);
  });

  async function agentClient(baseUrl: string, existingCookie?: string) {
    const cookie =
      existingCookie ??
      extractCookie(
        await fetch(baseUrl + '/api/auth/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
          body: JSON.stringify({ password: 'test-password' }),
        }),
      );
    const headers = {
      Cookie: cookie,
      'X-NAI-RICE-Client': '1',
      'Content-Type': 'application/json',
    };
    const rpc = async (method: string, body: Record<string, unknown> = {}, status = 200) => {
      const res = await fetch(baseUrl + '/api/rpc/' + encodeURIComponent(method), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      const data = await res.json();
      expect(res.status, data.error).toBe(status);
      return data.result;
    };

    return { rpc, headers };
  }

  it('restores encrypted GitHub login after server restart and forgets it on disconnect', async () => {
    const agentFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          device_code: 'private-device',
          user_code: 'TEST-CODE',
          verification_uri: 'https://github.com/login/device',
          expires_in: 900,
          interval: 1,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ access_token: 'gho_test', refresh_token: 'ghr_test', expires_in: 3600 }),
      )
      .mockResolvedValueOnce(Response.json({ login: 'example' }));
    const config = { webAgent: true, githubClientId: 'client', agentFetch };
    const first = await bootTestServer(config);
    const { rpc, headers } = await agentClient(first.baseUrl);
    const base = { tab: 'first-tab-00000000', args: [] };
    const id = crypto.randomUUID();
    const device = await rpc('agent:copilot-login', { ...base, args: ['start-persistent', id] });
    expect(device).toEqual({ kind: 'waiting', code: 'TEST-CODE', expiresAt: expect.any(Number) });
    await new Promise((resolve) => setTimeout(resolve, 1050));
    expect(await rpc('agent:copilot-login', { ...base, args: ['poll', id] })).toEqual({
      kind: 'complete',
    });
    await first.server.stop();
    const second = await bootTestServer(config, first.root);
    const next = await agentClient(second.baseUrl, headers.Cookie);
    const status = await next.rpc('agent:key-status', base);
    expect(status.copilotAccount).toEqual({ login: 'example', temporary: false });
    expect(JSON.stringify(status)).not.toMatch(/gho_test|ghr_test|private-device/);
    const { instanceId, revision } = await next.rpc('library:load');
    const { state } = await next.rpc('agent:state', base);
    await next.rpc('agent:clear-key', {
      ...base,
      version: { instanceId, revision },
      sessionId: state.sessionId,
      args: ['copilot'],
    });
    expect((await next.rpc('agent:key-status', base)).stored.copilot).toBe(false);
    expect(agentFetch).toHaveBeenCalledTimes(3);
  });

  it('serves only the originating tab its live draft and finalizes once', async () => {
    const stream = new TransformStream<Uint8Array, Uint8Array>();
    const writer = stream.writable.getWriter();
    const encode = (data: unknown) =>
      new TextEncoder().encode('data: ' + JSON.stringify(data) + '\n\n');
    const fetcher = vi.fn(
      async () =>
        new Response(stream.readable, { headers: { 'Content-Type': 'text/event-stream' } }),
    );
    const { baseUrl } = await bootTestServer({ webAgent: true, agentFetch: fetcher });
    const { rpc } = await agentClient(baseUrl);
    const { library, revision, instanceId } = await rpc('library:load');
    library.settings.agent.responseProfiles = updateProfiles(library.settings.agent, {
      stream: true,
    });
    const version = await rpc('library:save', { instanceId, baseRevision: revision, library });
    const base = { tab: 'stream-test-000001', args: [], version };
    const { state } = await rpc('agent:state', base);
    const run = rpc('agent:send', {
      ...base,
      sessionId: state.sessionId,
      args: [{ text: 'test' }],
    });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    try {
      await writer.write(encode({ choices: [{ delta: { content: 'partial' } }] }));
      const live = await rpc('agent:state', base);
      const request = { ...base, runId: live.runId, responseId: live.state.responseId };
      await vi.waitFor(async () =>
        expect(await rpc('agent:draft', request)).toMatchObject({ text: 'partial' }),
      );
      expect(await rpc('agent:draft', { ...request, tab: 'stream-test-000002' })).toBeNull();
      expect(await rpc('agent:draft', { ...request, runId: 'stale' })).toBeNull();
      expect(JSON.stringify(live.state)).not.toContain('partial');
      await writer.write(
        encode({ choices: [{ delta: { content: ' answer' }, finish_reason: 'stop' }] }),
      );
      await writer.write(new TextEncoder().encode('data: [DONE]\n\n'));
      const final = await run;
      expect(final.messages.at(-1).text).toBe('partial answer');
      expect(await rpc('agent:draft', request)).toBeNull();
    } finally {
      await writer.close().catch(() => undefined);
      await run;
    }
  });
  it('keeps cards and conversations across agent disable, restart and re-enable', async () => {
    const first = await bootTestServer({
      webAgent: true,
      agentFetch: async () =>
        Response.json({ choices: [{ message: { content: 'saved answer' } }] }),
    });
    const { rpc, headers } = await agentClient(first.baseUrl);
    const { instanceId, revision } = await rpc('library:load');
    const base = { tab: 'first-tab-00000000', args: [], version: { instanceId, revision } };
    const { state } = await rpc('agent:state', base);
    const input = { ...base, sessionId: state.sessionId };
    await rpc('agent:save-key', { ...input, args: ['openai-compat', 'synthetic-key'] });
    const card = await rpc('risu:card', { op: 'create', name: 'retained', clientId: 'test' });
    await rpc('agent:send', { ...input, args: [{ text: 'test' }] });
    await first.server.stop();
    const second = await bootTestServer({}, first.root);
    const off = await agentClient(second.baseUrl, headers.Cookie);
    await off.rpc('agent:state', base, 404);
    expect(
      (await off.rpc('risu:card', { op: 'select', id: card.summary.sessionId, clientId: 'reopen' }))
        .summary.fields.name,
    ).toBe('retained');
    await second.server.stop();
    const third = await bootTestServer(
      {
        webAgent: true,
        agentFetch: async () => {
          throw Error('unexpected provider call');
        },
      },
      first.root,
    );
    const on = await agentClient(third.baseUrl, headers.Cookie);
    await on.rpc('library:load');
    expect((await on.rpc('agent:key-status', base)).stored['openai-compat']).toBe(true);
    expect(await on.rpc('agent:export-markdown', base)).toContain('saved answer');
    await on.rpc('agent:send', { ...input, args: [{ text: 'stale' }] }, 400);
  });

  it('restores a paused run across restart and consumes its continue button once', async () => {
    const first = await bootTestServer({
      webAgent: true,
      agentFetch: async () =>
        Response.json({
          choices: [
            {
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'read',
                    type: 'function',
                    function: { name: 'list_projects', arguments: '{}' },
                  },
                ],
              },
            },
          ],
        }),
    });
    const { rpc, headers } = await agentClient(first.baseUrl);
    const { instanceId, revision, library } = await rpc('library:load');
    library.settings.agent.maxSteps = 1;
    const version = await rpc('library:save', { instanceId, baseRevision: revision, library });
    const base = { tab: 'continue-000000001', args: [], version };
    const { state } = await rpc('agent:state', base);
    const input = { ...base, sessionId: state.sessionId };
    const run = rpc('agent:send', { ...input, args: [{ text: 'test' }] });
    try {
      await vi.waitFor(async () => {
        const current = await rpc('agent:state', base);
        expect(current.state.pendingApproval?.stepId).toBe('read');
      });
      const { runId } = await rpc('agent:state', base);
      await rpc('agent:approve', { ...input, runId, args: ['read', true] });
      expect((await run).messages.at(-1).canContinue).toBe(true);
    } finally {
      const { runId } = await rpc('agent:state', base);
      if (runId) await rpc('agent:stop', { ...input, runId });
      await run;
    }
    await first.server.stop();
    const provider = vi.fn(async () =>
      Response.json({ choices: [{ message: { content: 'finished' } }] }),
    );
    const restarted = await bootTestServer({ webAgent: true, agentFetch: provider }, first.root);
    const next = await agentClient(restarted.baseUrl, headers.Cookie);
    const latest = await next.rpc('library:load');
    const pause = (await next.rpc('agent:state', base)).state.messages.at(-1);
    const resume = {
      ...input,
      version: { instanceId: latest.instanceId, revision: latest.revision },
      args: [pause.id],
    };
    await next.rpc('agent:continue', { ...resume, version }, 400);
    const final = await next.rpc('agent:continue', resume);
    expect(final.messages.at(-1).text).toBe('finished');
    await next.rpc('agent:continue', resume, 400);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('runs approved web tools once, rejects stale writes and protects later edits from undo', async () => {
    let calls: { name: string; args: unknown }[] = [];
    const { baseUrl, server } = await bootTestServer({
      webAgent: true,
      agentFetch: async () => {
        const tools = calls.splice(0);
        return Response.json({
          choices: [
            {
              message: tools.length
                ? {
                    content: '',
                    tool_calls: tools.map(({ name, args }, i) => ({
                      id: 'step-' + i,
                      type: 'function',
                      function: { name, arguments: JSON.stringify(args) },
                    })),
                  }
                : { content: 'finished' },
            },
          ],
        });
      },
    });
    const { rpc, headers } = await agentClient(baseUrl);
    const { library, instanceId, revision } = await rpc('library:load');
    const project = createProject('test-project', {
      presetId: library.presets[0].id,
      emotionSetId: library.emotionSets[0].id,
      referenceId: '',
      mode: 'txt2img',
    });
    const projectId = project.id;
    const emotionId = library.emotionSets[0].emotions[0].id;
    library.projects.push(project);
    library.settings.agent.autoApproveWrite = true;
    library.settings.mcp.pauseOnEnqueue = false;
    const version = await rpc('library:save', { library, instanceId, baseRevision: revision });
    const a = await rpc('risu:card', { op: 'create', name: 'card', clientId: 'test' });
    const card = { id: a.summary.sessionId, revision: a.cards[0].updatedAt };
    const base = { tab: 'first-tab-00000000', args: [], version, card };
    const { state } = await rpc('agent:state', base);
    const input = { ...base, sessionId: state.sessionId };
    await rpc('agent:save-key', { ...input, args: ['openai-compat', 'test-key'] });
    const imageBase64 = (
      await sharp({ create: { width: 16, height: 16, channels: 3, background: 'red' } })
        .png()
        .toBuffer()
    ).toString('base64');
    const change = {
      name: 'upsert_character',
      args: { name: 'test', promptSets: [{ name: 'test', positive: 'test' }] },
    };
    calls = [
      change,
      { name: 'enqueue_scenes', args: { projectId, emotionIds: [emotionId] } },
      { name: 'import_scene_result', args: { projectId, emotionId, imageBase64 } },
      { name: 'add_risu_asset', args: { assetName: 'sample', imageBase64 } },
      { name: 'export_project', args: { projectId, target: 'latest', format: 'png' } },
    ];
    const pending = async () => {
      for (let i = 0; i < 150; i++) {
        const value = await rpc('agent:state', base);
        if (value.state.pendingApproval)
          return { ...input, runId: value.runId, args: [value.state.pendingApproval.stepId, true] };
        if (i > 3 && !value.state.running) throw Error(value.state.lastError ?? 'stopped');
        await new Promise((r) => setTimeout(r, 15));
      }
      throw Error('approval timeout');
    };
    vi.spyOn(AccountService.prototype, 'latest', 'get').mockReturnValue({
      stored: true,
      secureStorageAvailable: true,
      tier: 3,
      anlas: 1000,
    });
    const enqueue = vi
      .spyOn(GenerationRequests.prototype, 'enqueue')
      .mockImplementation(async () => ({ snapshot: toQueueView(server.queue.getSnapshot()) }));
    const send = () => rpc('agent:send', { ...input, args: [{ text: 'test' }] });
    let run = send();
    try {
      for (let i = 0; i < 5; i++) {
        const approval = await pending();
        if (i === 3)
          await rpc('agent:approve', { ...approval, card: { ...card, id: 'other' } }, 400);
        await rpc('agent:approve', approval);
        await rpc('agent:approve', approval, 400);
      }
      const result: AgentSessionState = await run;
      const steps = result.messages.flatMap((m) => m.steps ?? []);
      expect(steps.filter((s) => s.error)).toEqual([]);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(server.queue.getSnapshot().paused).toBe(true);
      const url = baseUrl + '/api/download/' + steps.at(-1)?.exportPath;
      const zip = await fetch(url, { headers });
      expect(
        Buffer.from(await zip.arrayBuffer())
          .subarray(0, 2)
          .toString(),
      ).toBe('PK');
      expect((await fetch(url, { headers })).status).toBe(404);
      const latest = await rpc('library:load');
      expect(latest.revision).toBe(version.revision + 1);
      input.version = { instanceId, revision: latest.revision };
      calls = [change];
      run = send();
      const approval = await pending();
      input.version = await rpc('library:save', {
        library: latest.library,
        instanceId,
        baseRevision: latest.revision,
      });
      await rpc('agent:approve', approval);
      expect((await run).lastError).toContain('변경');
      await rpc('agent:undo', { ...input, args: [steps[0].activityId] }, 400);
      expect((await rpc('library:load')).revision).toBe(latest.revision + 1);
    } finally {
      vi.restoreAllMocks();
      const current = await rpc('agent:state', base);
      if (current.runId) await rpc('agent:stop', { ...input, runId: current.runId });
      await run;
    }
  });

  it('limits pending plans to the requesting browser and binds web keys to the chosen endpoint', async () => {
    let calls = 0;
    const { baseUrl, stateDir } = await bootTestServer({
      webAgent: true,
      agentFetch: async () => {
        calls++;
        return Response.json({
          choices: [
            {
              message:
                calls === 1
                  ? {
                      content: '',
                      tool_calls: [
                        {
                          id: 'plan',
                          type: 'function',
                          function: {
                            name: 'ask_plan',
                            arguments: JSON.stringify({
                              title: 'Plan',
                              stages: [
                                { id: 'one', label: 'One', scopes: ['read'] },
                                { id: 'two', label: 'Two', scopes: ['write'] },
                              ],
                            }),
                          },
                        },
                      ],
                    }
                  : { content: 'finished' },
            },
          ],
        });
      },
    });
    const { rpc } = await agentClient(baseUrl);
    const { library, instanceId, revision } = await rpc('library:load');
    const base = { tab: 'first-tab-00000000', args: [], version: { instanceId, revision } };
    const { state } = await rpc('agent:state', base);
    const input = { ...base, sessionId: state.sessionId };
    await rpc('agent:save-key', { ...input, args: ['openai-compat', 'synthetic-test-value'] });
    expect(await fs.readFile(path.join(stateDir, 'ai-keys.vault'), 'utf8')).not.toContain(
      'synthetic-test-value',
    );
    const response = rpc('agent:send', { ...input, args: [{ text: 'test' }] });
    try {
      let current = await rpc('agent:state', base);
      for (let i = 0; i < 80 && !current.state.pendingPlan; i++) {
        await new Promise((resolve) => setTimeout(resolve, 15));
        current = await rpc('agent:state', base);
      }
      expect(current.state.pendingPlan).toBeDefined();
      const other = { ...input, tab: 'other-tab-00000000' };
      expect((await rpc('agent:state', other)).runId).toBeUndefined();
      await rpc('agent:stop', { ...other, runId: current.runId }, 400);
      await rpc('agent:send', { ...input, args: [{ text: 'duplicate' }] }, 400);
      const approval = {
        ...input,
        runId: current.runId,
        args: [{ planId: current.state.pendingPlan.planId, stageId: 'one' }],
      };
      await rpc('agent:resolve-plan', approval);
      await rpc('agent:resolve-plan', approval, 400);
      expect((await response).running).toBe(false);
      expect(calls).toBe(2);
    } finally {
      const current = await rpc('agent:state', base);
      if (current.runId) await rpc('agent:stop', { ...input, runId: current.runId });
      await response;
    }
    library.settings.agent.baseUrl = 'https://example.com/v1';
    await rpc('library:save', { library, instanceId, baseRevision: revision });
    expect((await rpc('agent:key-status', base)).stored['openai-compat']).toBe(false);
    expect(await rpc('agent:export-markdown', input)).toContain('finished');
  });

  it('keeps card targets separate, rejects stale changes and round trips exports', async () => {
    const { baseUrl } = await bootTestServer();
    const cookie = extractCookie(
      await fetch(baseUrl + '/api/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
        body: JSON.stringify({ password: 'test-password' }),
      }),
    );
    const headers = { Cookie: cookie, 'X-NAI-RICE-Client': '1' };
    const card = async (body: Record<string, unknown>) => {
      const res = await fetch(baseUrl + '/api/rpc/risu%3Acard', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: 'test', ...body }),
      });
      const data = (await res.json()) as { result: CardResult; error?: string };
      expect(res.status, data.error).toBe(200);
      return data.result;
    };
    const a = await card({ op: 'create', name: 'A' });
    const b = await card({ op: 'create', name: 'B' });
    const active = a.summary!.sessionId;
    const target = { id: active, revision: a.cards[0].updatedAt };
    const edited = await card({
      op: 'fields',
      active,
      target,
      fields: { ...a.summary!.fields, name: 'A1' },
    });
    expect(edited.summary!.fields.name).toBe('A1');
    const stale = await card({ op: 'fields', target, active, fields: a.summary!.fields });
    expect(stale.conflict).toBe(true);
    expect(stale.summary!.fields.name).toBe('A1');
    expect((await card({ op: 'select', id: b.summary!.sessionId })).summary!.fields.name).toBe('B');
    const updated = {
      id: active,
      revision: edited.cards.find((item) => item.id === active)!.updatedAt,
    };
    const result = await card({ op: 'export', format: 'charx', active, target: updated });
    const url = baseUrl + '/api/download/' + result.download!.downloadId;
    const response = await fetch(url, { headers });
    expect(response.status).toBe(200);
    const upload = await fetch(baseUrl + '/api/upload/risu', {
      method: 'POST',
      headers: { ...headers, 'X-Upload-Filename': 'card.charx' },
      body: await response.arrayBuffer(),
    });
    const { uploadToken } = (await upload.json()) as { uploadToken: string };
    expect((await card({ op: 'open', token: uploadToken })).summary!.fields.name).toBe('A1');
    expect((await fetch(url, { headers })).status).toBe(404);
  });

  it('supports revision conflict detection, blocks raw import paths, and serves one-time downloads', async () => {
    const { baseUrl } = await bootTestServer();
    const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
      body: JSON.stringify({ password: 'strong-password-123' }),
    });
    const cookie1 = extractCookie(setupRes);

    const login2 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NAI-RICE-Client': '1' },
      body: JSON.stringify({ password: 'strong-password-123' }),
    });
    const cookie2 = extractCookie(login2);

    const rpc = (cookie: string, method: string, body: Record<string, unknown> = {}) =>
      fetch(`${baseUrl}/api/rpc/${encodeURIComponent(method)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-NAI-RICE-Client': '1',
          Cookie: cookie,
        },
        body: JSON.stringify(body),
      });

    // Load initial library.
    const loadRes = await rpc(cookie1, 'library:load');
    expect(loadRes.status).toBe(200);
    const loaded = (await loadRes.json()) as {
      result: { library: any; revision: number; instanceId: string };
    };
    expect(loaded.result.revision).toBe(1);

    // Save with matching revision succeeds and increments revision.
    const save1 = await rpc(cookie1, 'library:save', {
      library: loaded.result.library,
      baseRevision: loaded.result.revision,
      clientId: 'client-a',
      instanceId: loaded.result.instanceId,
    });
    expect(save1.status).toBe(200);
    const saved1 = (await save1.json()) as { result: { revision: number } };
    expect(saved1.result.revision).toBe(2);

    // Stale revision from another device returns 409 Conflict with latest state.
    const stale = await rpc(cookie2, 'library:save', {
      library: loaded.result.library,
      baseRevision: 1,
      clientId: 'client-b',
      instanceId: loaded.result.instanceId,
    });
    expect(stale.status).toBe(409);
    const conflictBody = (await stale.json()) as { conflict?: { revision: number } };
    expect(conflictBody.conflict?.revision).toBe(2);
    const previousServer = await rpc(cookie2, 'library:save', {
      library: loaded.result.library,
      baseRevision: 2,
      instanceId: 'previous-server',
    });
    expect(previousServer.status).toBe(409);
    expect(await previousServer.json()).toMatchObject({
      conflict: { revision: 2, instanceId: loaded.result.instanceId },
    });
    const latest = await rpc(cookie2, 'library:current');
    expect(await latest.json()).toMatchObject({
      result: { revision: 2, instanceId: loaded.result.instanceId },
    });

    // Raw server filesystem path on package import is rejected.
    const rawPathRes = await rpc(cookie1, 'file:read-package', { path: '/etc/passwd' });
    expect(rawPathRes.status).toBe(400);

    // Media path traversal outside workspace returns 404.
    const traversalRes = await fetch(`${baseUrl}/api/media/..%2F..%2Fpackage.json`, {
      headers: { Cookie: cookie1 },
    });
    expect(traversalRes.status).toBe(404);

    // Export library produces a one-time download URL.
    const exportRes = await rpc(cookie1, 'file:export-library', { library: loaded.result.library });
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as {
      result: { downloadId: string; filename: string };
    };
    const dl1 = await fetch(`${baseUrl}/api/download/${exported.result.downloadId}`, {
      headers: { Cookie: cookie1 },
    });
    expect(dl1.status).toBe(200);
    expect(dl1.headers.get('content-disposition')).toContain('attachment');
    expect(await dl1.text()).toContain('"reference-inpaint-library"');

    // Second fetch of the same one-time download token must fail (404).
    const dl2 = await fetch(`${baseUrl}/api/download/${exported.result.downloadId}`, {
      headers: { Cookie: cookie1 },
    });
    expect(dl2.status).toBe(404);

    // Changing password invalidates session 2 while keeping session 1 active.
    const pwRes = await fetch(`${baseUrl}/api/auth/password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NAI-RICE-Client': '1',
        Cookie: cookie1,
      },
      body: JSON.stringify({
        currentPassword: 'strong-password-123',
        newPassword: 'new-strong-password-456',
      }),
    });
    expect(pwRes.status).toBe(200);
    expect((await rpc(cookie1, 'app:version')).status).toBe(200);
    expect((await rpc(cookie2, 'app:version')).status).toBe(401);

    // Logout revokes session 1 as well.
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NAI-RICE-Client': '1',
        Cookie: cookie1,
      },
      body: JSON.stringify({ all: true }),
    });
    expect(logoutRes.status).toBe(200);
    expect((await rpc(cookie1, 'app:version')).status).toBe(401);
  });
});
