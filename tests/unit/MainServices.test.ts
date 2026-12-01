import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AccountService } from '../../electron/services/AccountService';
import { GenerationRequests } from '../../electron/services/GenerationRequests';
import type { TokenStore, WorkspaceFolders } from '../../electron/services/ports';
import { WorkspaceShell } from '../../electron/services/WorkspaceShell';
import type {
  GenerationJobSnapshot,
  InpaintJobSnapshot,
  QueueSnapshot,
} from '../../src/core/domain/types';
import type { TokenStatus } from '../../src/shared/ipc';

function memoryVault(...tokens: string[]): TokenStore & {
  items: Array<{ id: string; name: string; token: string }>;
  activeId?: string;
} {
  const items = tokens.map((token, index) => ({
    id: `a${index}`,
    name: `계정 ${index + 1}`,
    token,
  }));
  return {
    items,
    activeId: items[0]?.id,
    async getStatus() {
      return { stored: this.items.length > 0, secureStorageAvailable: true };
    },
    async accounts() {
      return {
        activeId: this.activeId,
        accounts: this.items.map(({ id, name }) => ({ id, name })),
      };
    },
    async read(id) {
      const item = this.items.find((entry) => entry.id === (id ?? this.activeId));
      if (!item) throw new Error('저장된 NovelAI 토큰이 없습니다.');
      return item.token;
    },
    async add(name, token) {
      const id = `a${this.items.length}`;
      this.items.push({ id, name, token });
      this.activeId ??= id;
      return id;
    },
    async rename(id, name) {
      const item = this.items.find((entry) => entry.id === id);
      if (item) item.name = name;
    },
    async setActive(id) {
      this.activeId = id;
    },
    async remove(id) {
      this.items = this.items.filter((entry) => entry.id !== id);
      if (this.activeId === id) this.activeId = this.items[0]?.id;
    },
  };
}

/** 토큰 이름에 V5 할당량을 적는다(`good`은 0%, `full`은 80%). */
const checker = {
  validateToken: async (token: string) => {
    if (token === 'bad') throw new Error('401');
    return {
      valid: true,
      anlas: 10,
      tier: 3,
      v5Quota: { percent: token === 'full' ? 80 : 0, isNegative: false, timeUntilNextPercent: 0 },
    };
  },
};

const v5Job = {
  kind: 'txt2img' as const,
  settings: { model: 'nai-diffusion-5-curated', steps: 28 },
  canvasWidth: 832,
  canvasHeight: 1216,
} as unknown as Parameters<AccountService['tokenFor']>[0];

describe('AccountService', () => {
  it('검증한 뒤 저장하고 마지막 상태를 기억해 알려', async () => {
    const vault = memoryVault();
    const published: TokenStatus[] = [];
    const account = new AccountService(vault, checker, (status) => published.push(status));
    const saved = await account.addAccount('', '  good  ');
    expect(vault.items[0].token).toBe('good');
    expect(saved).toMatchObject({ stored: true, valid: true, anlas: 10 });
    expect(account.latest?.v5Quota?.percent).toBe(0);
    await account.refresh();
    expect(published).toHaveLength(2);
    await account.removeAccount(vault.items[0].id);
    expect(account.latest).toBeUndefined();
    expect(await account.refresh()).toBeUndefined();
    await expect(account.addAccount('', 'bad')).rejects.toThrow('401');
    expect(vault.items).toHaveLength(0);
  });

  it('V5 할당량을 다 쓰면 할당량이 남은 다음 계정으로 바꾸고, 꺼져 있으면 그대로 써', async () => {
    const vault = memoryVault('good', 'good', 'full');
    let rotate = true;
    const account = new AccountService(
      vault,
      checker,
      () => undefined,
      () => rotate,
    );
    await account.validateStored();
    expect(account.latest?.v5Spare).toBe(true);
    rotate = false;
    expect(await account.tokenFor(v5Job)).toBe('good');
    rotate = true;
    expect(await account.tokenFor(v5Job)).toBe('full');
    expect(vault.activeId).toBe('a2');
    expect(account.latest?.accounts?.find((item) => item.active)?.name).toBe('계정 3');
  });

  it('바꿔도 무료가 아닌 작업이나 V5가 아닌 모델은 계정을 바꾸지 않아', async () => {
    const vault = memoryVault('good', 'full');
    const account = new AccountService(
      vault,
      checker,
      () => undefined,
      () => true,
    );
    await account.validateStored();
    const large = { ...v5Job, canvasWidth: 1216, canvasHeight: 1216 };
    const v45 = { ...v5Job, settings: { model: 'nai-diffusion-4-5-full', steps: 28 } };
    expect(await account.tokenFor(large)).toBe('good');
    expect(await account.tokenFor(v45 as typeof v5Job)).toBe('good');
    expect(vault.activeId).toBe('a0');
  });
});

describe('GenerationRequests', () => {
  const snapshot: QueueSnapshot = { paused: false, updatedAt: '', jobs: [] };
  const job = {
    kind: 'inpaint',
    id: 'j',
    createdAt: '',
    projectId: 'p1',
    projectName: '',
    characterName: '',
    emotionId: 'e',
    emotionName: '',
    emotionPrompt: '',
    presetName: '',
    promptSetName: '',
    emotionSetName: '',
    referenceName: '',
    prompt: '',
    negativePrompt: '',
    characterPrompt: '',
    characterNegativePrompt: '',
    source: { commonPositive: '', commonNegative: '', characterPositive: '' },
    seed: 1,
    variantIndex: 1,
    imagePath: 'inputs/a.png',
    maskPath: 'inputs/b.png',
    imageSha256: 'a'.repeat(64),
    maskSha256: 'b'.repeat(64),
    canvasWidth: 1216,
    canvasHeight: 832,
    outputRect: { x: 0, y: 0, width: 10, height: 10 },
    outputFilenameTemplate: '',
    keepDiagnosticCanvas: false,
    settings: {
      model: 'nai-diffusion-5-full-inpainting',
      sampler: 'k_euler',
      steps: 28,
      promptGuidance: 5,
      cfgRescale: 0,
      noiseSchedule: 'karras',
      inpaintStrength: 1,
      seedMode: 'fixed',
      variantsPerEmotion: 1,
      qualityTags: false,
      qualityLevel: 'standard',
      ucPreset: 'none',
      referenceInset: true,
      referenceInsetPosition: 'common-start',
      transparentBackground: false,
      transparentBackgroundPosition: 'common-start',
      emotionPosition: 'character-end',
      width: 832,
      height: 1216,
      img2imgStrength: 0.4,
      img2imgNoise: 0,
      effort: 'high',
      variety: false,
      smea: 'off',
      decrisp: false,
    },
    warnings: [],
  } satisfies InpaintJobSnapshot;

  function setup(latest?: TokenStatus, cachedVibes: string[] = []) {
    const queued: GenerationJobSnapshot[][] = [];
    const queuedEstimates: (number[] | undefined)[] = [];
    const requests = new GenerationRequests(
      {
        enqueue: async (jobs, anlas) => (queued.push(jobs), queuedEstimates.push(anlas), snapshot),
      },
      { latest, token: async () => 'token' },
      {
        readVibe: async (key) =>
          cachedVibes.some((cached) => key.startsWith(cached)) ? Buffer.from('V') : undefined,
      },
    );
    return { requests, queued, queuedEstimates };
  }

  it('인코딩만 가져온 바이브의 인코딩이 없으면 큐에 넣기 전에 막아', async () => {
    const { requests, queued } = setup();
    const vibe = {
      name: '노을',
      imagePath: `inputs/${'c'.repeat(64)}.png`,
      imageSha256: 'c'.repeat(64),
      strength: 0.5,
      informationExtracted: 1,
      encodingId: 'd'.repeat(64),
    };
    const encodedOnly = {
      ...job,
      settings: { ...job.settings, model: 'nai-diffusion-4-5-full-inpainting' },
      aid: { kind: 'vibe' as const, vibes: [vibe] },
    };
    await expect(requests.enqueue({ jobs: [encodedOnly] })).rejects.toThrow('인코딩만');
    expect(queued).toHaveLength(0);
  });

  it('무료 기준 안이면 예상 0으로 큐에 넣어', async () => {
    const { requests, queued, queuedEstimates } = setup();
    await requests.enqueue({ jobs: [job] });
    expect(queued).toHaveLength(1);
    expect(queuedEstimates).toEqual([[0]]);
  });

  it('Anlas가 들어도 묻지 않고 작업마다 예상값을 큐에 넘겨', async () => {
    const { requests, queued, queuedEstimates } = setup({
      stored: true,
      secureStorageAvailable: true,
      tier: 1,
    });
    await requests.enqueue({ jobs: [job, { ...job, id: 'j2' }] });
    expect(queued).toHaveLength(1);
    expect(queuedEstimates).toEqual([[20, 20]]);
  });

  it('처음 쓰는 바이브는 바이브마다 인코딩 2 Anlas를 첫 작업의 예상에만 더하고, 인코딩한 적이 있으면 더하지 않아', async () => {
    const vibe = (sha: string) => ({
      name: '노을',
      imagePath: `inputs/${sha}.png`,
      imageSha256: sha,
      strength: 0.6,
      informationExtracted: 1,
    });
    const vibeJob = {
      ...job,
      settings: { ...job.settings, model: 'nai-diffusion-4-5-full-inpainting' },
      aid: { kind: 'vibe' as const, vibes: [vibe('c'.repeat(64)), vibe('d'.repeat(64))] },
    };
    const fresh = setup();
    await fresh.requests.enqueue({ jobs: [vibeJob, { ...vibeJob, id: 'j2' }] });
    expect(fresh.queuedEstimates).toEqual([[4, 0]]);
    const cached = setup(undefined, ['c'.repeat(64), 'd'.repeat(64)]);
    await cached.requests.enqueue({ jobs: [vibeJob] });
    expect(cached.queuedEstimates).toEqual([[0]]);
  });

  it('형식이 어긋난 요청은 거부해', async () => {
    const { requests } = setup();
    await expect(requests.enqueue({ jobs: [{ ...job, projectId: '..' }] })).rejects.toThrow('형식');
    await expect(requests.enqueue(null)).rejects.toThrow('형식');
  });
});

describe('WorkspaceShell', () => {
  it('없는 폴더는 휴지통으로 보내지 않고, 있는 폴더는 실제 경로를 확인한 뒤 보내', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'rice-shell-'));
    const trashed: string[] = [];
    const verified: string[] = [];
    const folders = {
      root,
      projectDir: (id: string) => path.join(root, id),
      referenceDir: (id: string) => path.join(root, 'missing', id),
      verifyReal: async (absolute: string) => (verified.push(absolute), absolute),
    } as unknown as WorkspaceFolders;
    const shell = new WorkspaceShell(folders, {
      openPath: async () => '',
      trashItem: async (item: string) => void trashed.push(item),
      showItemInFolder: () => undefined,
    });
    await shell.trashReference('r1');
    expect(trashed).toEqual([]);
    await shell.trashProject('');
    expect(verified).toEqual([root]);
    expect(trashed).toEqual([root]);
  });
});
