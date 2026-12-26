type SaveTask = () => Promise<void | 'conflict'>;
type PendingSave = { due: boolean; task: SaveTask; timer: ReturnType<typeof setTimeout> };
type ActiveSave = { done: Promise<boolean>; superseded: boolean };

export class SaveQueue {
  private readonly pending = new Map<string, PendingSave>();
  private readonly active = new Map<string, ActiveSave>();
  private readonly failed = new Map<string, SaveTask>();
  private epoch = 0;

  constructor(
    private readonly report: (state: 'saved' | 'saving' | 'error') => void,
    private readonly onError: (error: unknown) => void,
  ) {}

  private refresh() {
    this.report(
      this.failed.size ? 'error' : this.pending.size || this.active.size ? 'saving' : 'saved',
    );
  }

  schedule(key: string, task: SaveTask, delay = 400) {
    clearTimeout(this.pending.get(key)?.timer);
    this.failed.delete(key);
    this.pending.set(key, {
      task,
      due: false,
      timer: setTimeout(() => {
        const pending = this.pending.get(key);
        if (pending) pending.due = true;
        void this.start(key);
      }, delay),
    });
    this.refresh();
  }

  private start(key: string): Promise<boolean> {
    const running = this.active.get(key);
    if (running) return running.done;
    const pending = this.pending.get(key);
    if (!pending) return Promise.resolve(true);
    clearTimeout(pending.timer);
    this.pending.delete(key);
    const entry: ActiveSave = { done: Promise.resolve(true), superseded: false };
    this.active.set(key, entry);
    entry.done = this.execute(key, entry, pending.task);
    return entry.done;
  }

  private async execute(key: string, entry: ActiveSave, task: SaveTask) {
    try {
      const result = await task();
      return result !== 'conflict' && !entry.superseded;
    } catch (error) {
      if (!entry.superseded) {
        if (!this.pending.has(key)) this.failed.set(key, task);
        this.onError(error);
      }
      return false;
    } finally {
      if (this.active.get(key) === entry) {
        this.active.delete(key);
        if (this.pending.get(key)?.due) void this.start(key);
        this.refresh();
      }
    }
  }

  async flush(retry = false) {
    const epoch = this.epoch;
    if (retry) for (const [key, task] of this.failed) this.schedule(key, task);
    while (this.pending.size || this.active.size) {
      const keys = new Set([...this.pending.keys(), ...this.active.keys()]);
      const results = await Promise.all([...keys].map((key) => this.start(key)));
      if (this.epoch !== epoch || results.includes(false)) return false;
    }
    return !this.failed.size;
  }

  discard(key: string) {
    const running = this.active.get(key);
    const dirty =
      this.pending.has(key) || this.failed.has(key) || Boolean(running && !running.superseded);
    if (running) running.superseded = true;
    clearTimeout(this.pending.get(key)?.timer);
    this.pending.delete(key);
    this.failed.delete(key);
    if (dirty) this.epoch++;
    this.refresh();
    return dirty;
  }

  reset() {
    this.epoch++;
    for (const item of this.pending.values()) clearTimeout(item.timer);
    for (const item of this.active.values()) item.superseded = true;
    this.pending.clear();
    this.active.clear();
    this.failed.clear();
    this.refresh();
  }
}
