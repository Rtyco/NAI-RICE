import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type {
  GenerationRecord,
  GenerationJobSnapshot,
  QueueSnapshot,
  QueueView,
  QueuedGenerationJob,
} from '../../src/core/domain/types';
import {
  cancel as cancelJob,
  complete,
  createQueuedJob,
  fail,
  interruptIfRunning,
  isFinished,
  requeueAfterPause,
  resetForRetry,
  restoreQueuedJob,
  startAttempt,
} from '../../src/core/jobs/JobLifecycle';
import { toQueueView } from '../../src/core/jobs/QueueView';
import { DEFAULT_SETTINGS } from '../../src/core/model/defaults';
import { NaiApiError } from '../../src/core/providers/NaiErrors';
import { atomicWrite, sha256 } from './fsUtils';
import { saveGenerationOutput } from './GenerationOutput';
import type { GenerationPreview } from '../../src/shared/ipc';
import { ensurePng } from './Images';
import type { GenerationStore, ImageGenerator } from './ports';
import { RequestPacer, type RequestDelayConfig } from './RequestPacer';
import { VibeEncoder } from './VibeEncoder';

/** `aid`는 캐릭터 레퍼런스 그림들 또는 인코딩할 바이브 원본들. */
type JobInputs = { image?: Buffer; mask?: Buffer; aid?: Buffer[] };

const RETRY_DELAYS_MS = [2_000, 5_000, 10_000];

type QueueDependencies = {
  persistencePath: string;
  library: GenerationStore;
  provider: ImageGenerator;
  /** 요청마다 읽는다. 계정을 바꾸면 작업마다 다른 토큰일 수 있다. */
  token: (job: QueuedGenerationJob) => Promise<string>;
  emit: (view: QueueView) => void;
  onRecord: (record: GenerationRecord) => void;
  /** 조회 실패는 무시한다. */
  anlas?: (token: string) => Promise<number | undefined>;
  /** ms. 요청마다 읽는다. */
  requestDelayMs?: () => RequestDelayConfig;
  /** 요청마다 읽는다. */
  streaming?: () => boolean;
  /** 큐에 넣을 때 읽는다. 첫 시도 포함. */
  maxAttempts?: () => number;
  /** ms. 요청마다 읽는다. */
  requestTimeoutMs?: () => number;
  /** 끝난 작업을 남기는 수 */
  finishedKept?: () => number;
  onPreview?: (preview: GenerationPreview) => void;
  /** 작업에 `lineFix`나 `refine`이 있을 때 끝난 뒤 이어 붙일 작업(구분선 지우기, 다듬기). */
  followUps?: (
    job: QueuedGenerationJob,
    records: GenerationRecord[],
  ) => Promise<{ jobs: GenerationJobSnapshot[]; estimates: number[] }>;
};

/** NovelAI 웹처럼 i2i·인페인트는 세기만큼만 돈다고 본다. 넘치면 화면이 100%로 자른다. */
function previewSteps(job: QueuedGenerationJob): number {
  const strength =
    job.kind === 'img2img'
      ? job.strength
      : job.kind === 'inpaint'
        ? job.settings.inpaintStrength
        : 1;
  return Math.max(1, Math.ceil(job.settings.steps * strength));
}

export class GenerationQueue {
  private snapshot: QueueSnapshot = {
    paused: false,
    updatedAt: new Date(0).toISOString(),
    jobs: [],
  };
  private processing = false;
  private writing: Promise<void> = Promise.resolve();
  private activeController?: AbortController;
  private activeJobId?: string;
  private wakeRetry?: () => void;
  private readonly pacer: RequestPacer;
  private readonly vibes: VibeEncoder;

  constructor(private readonly dependencies: QueueDependencies) {
    this.pacer = new RequestPacer(() => dependencies.requestDelayMs?.() ?? 0);
    this.vibes = new VibeEncoder(dependencies.library, dependencies.provider, this.pacer);
  }

  async initialize(): Promise<void> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.dependencies.persistencePath, 'utf8')) as {
        jobs?: unknown[];
      };
      const jobs = (parsed.jobs ?? [])
        .map(restoreQueuedJob)
        .filter((job): job is QueuedGenerationJob => Boolean(job));
      this.snapshot = {
        // 재시작 직후 의도치 않은 생성(Anlas 사용)을 막는다.
        paused: jobs.some((job) => job.status === 'queued'),
        updatedAt: new Date().toISOString(),
        jobs: jobs.map(interruptIfRunning),
      };
    } catch {
      this.snapshot = { paused: false, updatedAt: new Date().toISOString(), jobs: [] };
    }
    await this.commit();
  }

  getSnapshot(): QueueSnapshot {
    return structuredClone(this.snapshot);
  }

  /** `anlasEstimates`는 표시용. `front`면 실행 중인 작업 바로 뒤(대기열 맨 앞)에 넣는다. */
  async enqueue(
    jobs: GenerationJobSnapshot[],
    anlasEstimates?: number[],
    options?: { front?: boolean },
  ): Promise<QueueSnapshot> {
    const added = this.queued(jobs, anlasEstimates);
    if (options?.front) {
      const insertAt = this.firstQueuedIndex();
      this.snapshot.jobs.splice(insertAt, 0, ...added);
    } else {
      this.snapshot.jobs.push(...added);
    }
    return this.run();
  }

  /** 첫 대기 작업의 위치. 대기 작업이 없으면 실행 중인 작업 바로 뒤(없으면 끝). */
  private firstQueuedIndex(): number {
    const queuedAt = this.snapshot.jobs.findIndex((job) => job.status === 'queued');
    if (queuedAt >= 0) return queuedAt;
    const runningAt = this.snapshot.jobs.findIndex(
      (job) => job.status === 'generating' || job.status === 'retry_wait',
    );
    return runningAt >= 0 ? runningAt + 1 : this.snapshot.jobs.length;
  }

  private queued(jobs: GenerationJobSnapshot[], anlasEstimates?: number[]): QueuedGenerationJob[] {
    const existing = new Set(this.snapshot.jobs.map((job) => job.id));
    return jobs.map((job, index) => {
      const id = existing.has(job.id) ? `${job.id}-${randomUUID()}` : job.id;
      existing.add(id);
      const item = createQueuedJob(job, id, this.dependencies.maxAttempts?.());
      if (anlasEstimates?.[index] !== undefined) item.anlasEstimate = anlasEstimates[index];
      return item;
    });
  }

  /** 원본 바로 뒤에 넣어 씬마다 원본과 다듬기가 짝으로 끝난다. 만들지 못해도 원본은 그대로 둔다. */
  private async addFollowUps(job: QueuedGenerationJob, records: GenerationRecord[]): Promise<void> {
    if ((!job.lineFix && !job.refine) || !this.dependencies.followUps) return;
    try {
      const { jobs, estimates } = await this.dependencies.followUps(job, records);
      if (!jobs.length) return;
      this.snapshot.jobs.splice(
        this.snapshot.jobs.indexOf(job) + 1,
        0,
        ...this.queued(jobs, estimates),
      );
      await this.commit();
    } catch (error) {
      console.warn('이어 붙일 작업을 만들지 못했습니다.', error);
    }
  }

  async pause(): Promise<QueueSnapshot> {
    this.snapshot.paused = true;
    await this.commit();
    return this.getSnapshot();
  }

  resume(): Promise<QueueSnapshot> {
    return this.run();
  }

  async cancel(jobId?: string): Promise<QueueSnapshot> {
    for (const job of this.snapshot.jobs) {
      if (!jobId || job.id === jobId) cancelJob(job);
    }
    if (!jobId || this.activeJobId === jobId) this.stopActive();
    await this.commit();
    return this.getSnapshot();
  }

  async cancelMany(jobIds: string[]): Promise<QueueSnapshot> {
    const targets = new Set(jobIds);
    let touched = false;
    for (const job of this.snapshot.jobs) {
      if (!targets.has(job.id)) continue;
      if (cancelJob(job)) touched = true;
    }
    if (this.activeJobId && targets.has(this.activeJobId)) this.stopActive();
    if (touched) await this.commit();
    return this.getSnapshot();
  }

  /** 선택한 대기 작업을 지정한 대기 작업 앞(`null`이면 맨 끝)으로 묶어 옮긴다. */
  async reorder(jobIds: string[], beforeJobId: string | null): Promise<QueueSnapshot> {
    const picked = new Set(jobIds);
    const moving = this.snapshot.jobs.filter(
      (job) => job.status === 'queued' && picked.has(job.id),
    );
    if (!moving.length) return this.getSnapshot();
    const movingIds = new Set(moving.map((job) => job.id));
    const remaining = this.snapshot.jobs.filter((job) => !movingIds.has(job.id));
    const targetIndex =
      beforeJobId !== null
        ? remaining.findIndex((job) => job.id === beforeJobId && job.status === 'queued')
        : -1;
    const insertAt = targetIndex >= 0 ? targetIndex : remaining.length;
    remaining.splice(insertAt, 0, ...moving);
    this.snapshot.jobs = remaining;
    await this.commit();
    return this.getSnapshot();
  }

  /** 선택한 대기 작업을 실행 순서 맨 앞으로 옮긴다. */
  async prioritize(jobIds: string[]): Promise<QueueSnapshot> {
    const picked = new Set(jobIds);
    const firstOther = this.snapshot.jobs.find(
      (job) => job.status === 'queued' && !picked.has(job.id),
    );
    if (!firstOther) return this.getSnapshot();
    return this.reorder(jobIds, firstOther.id);
  }

  retryFailed(): Promise<QueueSnapshot> {
    for (const job of this.snapshot.jobs) resetForRetry(job);
    return this.run();
  }

  retryJobs(jobIds: string[]): Promise<QueueSnapshot> {
    const targets = new Set(jobIds);
    let reset = false;
    for (const job of this.snapshot.jobs) {
      if (targets.has(job.id) && resetForRetry(job)) reset = true;
    }
    return reset ? this.run() : Promise.resolve(this.getSnapshot());
  }

  async clearFinished(): Promise<QueueSnapshot> {
    this.snapshot.jobs = this.snapshot.jobs.filter((job) => !isFinished(job.status));
    await this.commit();
    return this.getSnapshot();
  }

  /** 작업마다 저장하면 큐 파일을 수천 번 다시 쓰게 되어 한 번만 저장한다. */
  async cancelProject(projectId: string): Promise<void> {
    let touched = false;
    for (const job of this.snapshot.jobs) {
      if (job.projectId !== projectId) continue;
      touched = true;
      if (cancelJob(job) && this.activeJobId === job.id) this.stopActive();
    }
    if (!touched) return;
    // 진행 중인 작업은 처리 루프가 마무리한다.
    this.snapshot.jobs = this.snapshot.jobs.filter(
      (job) => job.projectId !== projectId || job.id === this.activeJobId,
    );
    await this.commit();
  }

  private async run(): Promise<QueueSnapshot> {
    this.snapshot.paused = false;
    await this.commit();
    void this.process();
    return this.getSnapshot();
  }

  private stopActive(): void {
    this.activeController?.abort();
    this.wakeRetry?.();
  }

  /** 큐 파일은 바뀔 때마다 통째로 저장·전송되어 기록이 쌓이면 수십 MB가 된다. 실패·중단은 다시 시도하도록 남긴다. */
  private pruneFinished(): void {
    const limit = this.dependencies.finishedKept?.() ?? DEFAULT_SETTINGS.keepFinishedJobs;
    let kept = 0;
    const drop = new Set<QueuedGenerationJob>();
    for (let i = this.snapshot.jobs.length - 1; i >= 0; i--) {
      const job = this.snapshot.jobs[i];
      if (job.status !== 'completed' && job.status !== 'cancelled') continue;
      if (job.id === this.activeJobId || ++kept <= limit) continue;
      drop.add(job);
    }
    if (drop.size) this.snapshot.jobs = this.snapshot.jobs.filter((job) => !drop.has(job));
  }

  private async commit(): Promise<void> {
    this.pruneFinished();
    this.snapshot.updatedAt = new Date().toISOString();
    const contents = `${JSON.stringify(this.snapshot, null, 2)}\n`;
    // Windows는 같은 파일로 rename이 겹치면 EPERM을 내므로 저장을 차례로 한다.
    const write = this.writing.then(() => atomicWrite(this.dependencies.persistencePath, contents));
    this.writing = write.catch(() => undefined);
    await write;
    this.dependencies.emit(toQueueView(this.snapshot));
  }

  private async process(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      while (!this.snapshot.paused) {
        const job = this.snapshot.jobs.find((candidate) => candidate.status === 'queued');
        if (!job) break;
        await this.processJob(job);
      }
    } finally {
      this.processing = false;
    }
  }

  private waitForRetry(delay: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, delay);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wakeRetry = done;
    }).finally(() => {
      this.wakeRetry = undefined;
    });
  }

  /** 등록 뒤 바뀌지 않았는지 해시로 확인한다. */
  private async loadInput(projectId: string, relative: string, hash: string): Promise<Buffer> {
    const file = await fs.readFile(
      await this.dependencies.library.resolveProjectReal(projectId, relative),
    );
    if (sha256(file) !== hash) {
      throw new Error(
        '입력 이미지 또는 마스크가 작업 스냅샷과 일치하지 않습니다. 다시 생성하십시오.',
      );
    }
    return file;
  }

  private async loadInputs(job: QueuedGenerationJob): Promise<JobInputs> {
    const aid =
      job.aid &&
      (await Promise.all(
        (job.aid.kind === 'character' ? job.aid.references : job.aid.vibes).map((file) =>
          this.loadInput(job.projectId, file.imagePath, file.imageSha256),
        ),
      ));
    if (job.kind === 'txt2img') return { aid };
    const image = () => this.loadInput(job.projectId, job.imagePath, job.imageSha256);
    if (job.kind !== 'inpaint') return { image: await image(), aid };
    const [loaded, mask] = await Promise.all([
      image(),
      this.loadInput(job.projectId, job.maskPath, job.maskSha256),
    ]);
    return { image: loaded, mask, aid };
  }

  private anlasNow(token: string): Promise<number | undefined> {
    return this.dependencies.anlas?.(token).catch(() => undefined) ?? Promise.resolve(undefined);
  }

  private async requestImage(
    job: QueuedGenerationJob,
    inputs: JobInputs,
    signal: AbortSignal,
  ): Promise<{ generated: Buffer[]; anlasSpent?: number }> {
    const token = await this.dependencies.token(job);
    const anlasBefore = await this.anlasNow(token);
    // 인코딩 비용도 이 결과의 Anlas에 들어가도록 전후 조회 사이에서 인코딩한다.
    const aid =
      inputs.aid && job.aid?.kind === 'vibe'
        ? await this.vibes.encodeAll(job.settings, job.aid.vibes, inputs.aid, token, signal)
        : inputs.aid;
    const { onPreview } = this.dependencies;
    const steps = previewSteps(job);
    const generated = await this.pacer.send(signal, () =>
      this.dependencies.provider.generate({
        token,
        job,
        ...inputs,
        aid,
        signal,
        ...(onPreview && this.dependencies.streaming?.()
          ? {
              onPreview: ({ image, step }: { image: Buffer; step: number }) =>
                onPreview({
                  jobId: job.id,
                  dataUrl: `data:image/jpeg;base64,${image.toString('base64')}`,
                  step,
                  steps,
                }),
            }
          : {}),
      }),
    );
    const anlasAfter = await this.anlasNow(token);
    const anlasSpent =
      anlasBefore !== undefined && anlasAfter !== undefined
        ? Math.max(0, anlasBefore - anlasAfter)
        : undefined;
    return { generated, anlasSpent };
  }

  private async generateOnce(
    job: QueuedGenerationJob,
    signal: AbortSignal,
  ): Promise<GenerationRecord[]> {
    const inputs = await this.loadInputs(job);
    const { generated, anlasSpent } = await this.requestImage(job, inputs, signal);
    const records: GenerationRecord[] = [];
    for (const [index, received] of generated.entries()) {
      const image = await ensurePng(received);
      records.push(
        await saveGenerationOutput(this.dependencies.library, job, image, anlasSpent, {
          index,
          count: generated.length,
        }),
      );
    }
    return records;
  }

  /** 다시 시도할 수 있고 기다리는 사이 취소·일시 중지가 없었으면 true. */
  private async retryAfterFailure(job: QueuedGenerationJob, error: unknown): Promise<boolean> {
    if (String(job.status) === 'cancelled') {
      await this.commit();
      return false;
    }
    const typed = error instanceof NaiApiError ? error : undefined;
    const delay = RETRY_DELAYS_MS[Math.min(job.attempts - 1, RETRY_DELAYS_MS.length - 1)];
    const retryAt = fail(
      job,
      {
        message: error instanceof Error ? error.message : String(error),
        kind: typed?.kind ?? 'local',
        retryable: typed?.retryable ?? false,
      },
      delay,
    );
    await this.commit();
    if (!retryAt) return false;
    await this.waitForRetry(delay);
    if (String(job.status) === 'cancelled') return false;
    if (!this.snapshot.paused) return true;
    requeueAfterPause(job);
    await this.commit();
    return false;
  }

  private async processJob(job: QueuedGenerationJob): Promise<void> {
    while (job.attempts < job.maxAttempts && job.status !== 'cancelled') {
      startAttempt(job);
      await this.commit();
      const controller = new AbortController();
      this.activeController = controller;
      this.activeJobId = job.id;
      const timeout = setTimeout(
        () => controller.abort(),
        this.dependencies.requestTimeoutMs?.() ?? DEFAULT_SETTINGS.requestTimeoutSec * 1000,
      );
      let records: GenerationRecord[];
      try {
        records = await this.generateOnce(job, controller.signal);
        for (const record of records) await this.dependencies.library.addGeneration(record);
        complete(job, { generationId: records[0].id, anlasSpent: records[0].anlasSpent });
      } catch (error) {
        // 진행 중 표시를 풀기 전에 기다려야 기다리는 동안에도 취소할 수 있다.
        if (await this.retryAfterFailure(job, error)) continue;
        return;
      } finally {
        clearTimeout(timeout);
        if (this.activeController === controller) {
          this.activeController = undefined;
          this.activeJobId = undefined;
        }
      }
      await this.announceCompleted(job, records);
      return;
    }
  }

  /** 결과는 이미 저장했다. 여기 오류를 생성 실패로 넘기면 완료한 작업을 실패로 바꾸려다 던져 큐가 멈춘다. */
  private async announceCompleted(
    job: QueuedGenerationJob,
    records: GenerationRecord[],
  ): Promise<void> {
    try {
      await this.commit();
    } catch (error) {
      console.warn('큐 파일을 저장하지 못했습니다. 다음 저장에 함께 씁니다.', error);
      this.dependencies.emit(toQueueView(this.snapshot));
    }
    for (const record of records) this.dependencies.onRecord(record);
    await this.addFollowUps(job, records);
  }
}
