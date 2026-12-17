import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { QueueJobView } from '../../core/domain/types';
import { isActive, isFinished } from '../../core/jobs/JobLifecycle';
import { FREE_PROJECT_ID } from '../../core/model/defaults';
import { queueBarShownOf, useLayout } from '../layout';
import { openEmotion, openFree, openProject, readUiState, saveUiState, useStore } from '../store';
import { queueCommands, STATUS, summarizeQueue } from '../queueSummary';
import { BottomSlotTarget } from './BottomSlot';
import { showContextMenu, type MenuItem } from './contextMenuStore';
import { Icon, type IconName } from './Icon';
import { dragPayload, readDragPayload, writeDragPayload } from './listDrag';
import { StreamPreview } from './StreamPreview';
import { rangeBetween, useBoxSelection } from './useBoxSelection';
import { useQueueBarFit } from './useHeaderFit';

const QUEUE_DRAG_TYPE = 'application/x-queue-job';
const QUEUE_HEIGHT_KEY = 'queue-panel-height';
const DEFAULT_QUEUE_HEIGHT = 280;
const MIN_QUEUE_HEIGHT = 120;
const COLLAPSE_QUEUE_HEIGHT = 72;

function maxQueueHeight(): number {
  return Math.max(DEFAULT_QUEUE_HEIGHT, Math.floor(window.innerHeight * 0.75));
}

function clampQueueHeight(value: number): number {
  return Math.round(Math.max(MIN_QUEUE_HEIGHT, Math.min(maxQueueHeight(), value)));
}

function readQueueHeight(): number | undefined {
  return readUiState<number | undefined>(
    QUEUE_HEIGHT_KEY,
    (raw) => {
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed >= MIN_QUEUE_HEIGHT ? Math.round(parsed) : undefined;
    },
    undefined,
  );
}

function writeQueueHeight(height: number | undefined): void {
  saveUiState(QUEUE_HEIGHT_KEY, height === undefined ? '' : String(Math.round(height)));
}

function anlasText(job: QueueJobView): string {
  const estimate = job.anlasEstimate;
  if (job.anlasSpent === undefined)
    return estimate === undefined ? '' : ` · 예상 ${estimate ? `약 ${estimate}` : '0'} Anlas`;
  const spent = job.anlasSpent ? `-${job.anlasSpent}` : '0';
  const expected =
    estimate !== undefined && (job.anlasSpent || estimate) ? ` (예상 ${estimate})` : '';
  return ` · Anlas ${spent}${expected}`;
}

function canRetry(job: QueueJobView): boolean {
  return job.status === 'failed' || job.status === 'interrupted';
}

function openJobTarget(job: QueueJobView): void {
  if (job.projectId === FREE_PROJECT_ID) return openFree();
  openProject(job.projectId);
  openEmotion(job.emotionId);
}

/** 막대를 숨기면 떠 있는 창의 팝업에서도 쓴다. */
export function QueueJobs() {
  const jobs = useStore((state) => state.queue.jobs);
  const { activeJobs, queuedIds, finishedJobs, orderedIds } = useMemo(() => {
    const running = jobs.filter(
      (job) => job.status === 'generating' || job.status === 'retry_wait',
    );
    const queued = jobs.filter((job) => job.status === 'queued');
    const finished = jobs.filter((job) => isFinished(job.status)).reverse();
    const active = [...running, ...queued];
    return {
      activeJobs: active,
      queuedIds: queued.map((job) => job.id),
      finishedJobs: finished,
      orderedIds: [...active, ...finished].map((job) => job.id),
    };
  }, [jobs]);

  const byId = useMemo(() => new Map(jobs.map((job) => [job.id, job])), [jobs]);
  const cancelPicked = (ids: string[]) => {
    const active = ids.filter((id) => {
      const job = byId.get(id);
      return job && isActive(job.status);
    });
    if (active.length) void queueCommands.cancelMany(active);
  };

  const selection = useBoxSelection<HTMLDivElement>(orderedIds, cancelPicked, {
    allowOnItems: true,
  });
  const checkAnchor = useRef<string>(undefined);
  const [dragging, setDragging] = useState<string[]>([]);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  if (!jobs.length)
    return (
      <div className="queue-jobs">
        <p className="hint">큐가 비어 있습니다.</p>
      </div>
    );

  const pickedJobs = orderedIds
    .filter((id) => selection.isSelected(id))
    .map((id) => byId.get(id)!)
    .filter(Boolean);
  const pickedActive = pickedJobs.filter((job) => isActive(job.status)).map((job) => job.id);
  const pickedQueued = pickedJobs.filter((job) => job.status === 'queued').map((job) => job.id);
  const pickedRetryable = pickedJobs.filter(canRetry).map((job) => job.id);

  const toggleCheck = (id: string, checked: boolean, shift: boolean) => {
    const ids = (shift && rangeBetween(orderedIds, checkAnchor.current, id)) || [id];
    checkAnchor.current = id;
    const next = new Set(selection.selected);
    for (const item of ids) {
      if (checked) next.add(item);
      else next.delete(item);
    }
    selection.selectAll([...next]);
  };

  const menuFor = (job: QueueJobView): MenuItem[] => {
    const multi = selection.selected.size > 1 && selection.isSelected(job.id);
    const activeTargets = multi ? pickedActive : isActive(job.status) ? [job.id] : [];
    const queuedTargets = multi ? pickedQueued : job.status === 'queued' ? [job.id] : [];
    const retryTargets = multi ? pickedRetryable : canRetry(job) ? [job.id] : [];
    return [
      { label: '해당 씬 열기', accessKey: 'O', onSelect: () => openJobTarget(job) },
      ...(queuedTargets.length
        ? [
            {
              label:
                queuedTargets.length > 1
                  ? `선택한 ${queuedTargets.length}개 맨 앞으로`
                  : '맨 앞으로 이동',
              accessKey: 'T',
              onSelect: () => {
                void queueCommands.prioritize(queuedTargets);
                selection.clear();
              },
            },
          ]
        : []),
      ...(retryTargets.length
        ? [
            {
              label:
                retryTargets.length > 1
                  ? `선택한 ${retryTargets.length}개 재시도`
                  : '이 작업 재시도',
              accessKey: 'R',
              onSelect: () => {
                void queueCommands.retryJobs(retryTargets);
                selection.clear();
              },
            },
          ]
        : []),
      ...(activeTargets.length
        ? [
            'divider' as const,
            {
              label: activeTargets.length > 1 ? `선택한 ${activeTargets.length}개 취소` : '취소',
              accessKey: 'C',
              danger: true,
              onSelect: () => {
                void queueCommands.cancelMany(activeTargets);
                selection.clear();
              },
            },
          ]
        : []),
    ];
  };

  let queueIndex = 0;
  const renderRow = (job: QueueJobView) => {
    const queued = job.status === 'queued';
    const orderNumber = queued ? ++queueIndex : undefined;
    const picked = selection.isSelected(job.id);
    const isDragging = dragging.includes(job.id);
    const isDropTarget = dropTarget === job.id;
    return (
      <article
        key={job.id}
        data-select-id={job.id}
        className={`queue-item ${job.status} ${picked ? 'picked' : ''} ${isDragging ? 'dragging' : ''} ${isDropTarget ? 'drop-target' : ''}`}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('button, input, .queue-grip')) return;
          selection.clickItem(event, job.id);
        }}
        onContextMenu={(event) => {
          if (selection.selected.size && !picked) selection.clear();
          showContextMenu(event, menuFor(job));
        }}
        onDragOver={(event) => {
          if (!queued || !event.dataTransfer.types.includes(QUEUE_DRAG_TYPE)) return;
          event.preventDefault();
          setDropTarget(job.id);
        }}
        onDragLeave={() => setDropTarget((current) => (current === job.id ? null : current))}
        onDrop={(event) => {
          const payload = readDragPayload(event, QUEUE_DRAG_TYPE);
          setDropTarget(null);
          if (!queued || !payload || payload.ids.includes(job.id)) return;
          event.preventDefault();
          event.stopPropagation();
          void queueCommands.reorder(payload.ids, job.id);
        }}
      >
        {queued ? (
          <span
            className="queue-grip"
            draggable
            title="끌어서 순서 바꾸기"
            aria-label="순서 바꾸기"
            onDragStart={(event) => {
              const selectedQueued = new Set(pickedQueued);
              const payload = dragPayload(job.id, selectedQueued, queuedIds);
              setDragging(payload.ids);
              writeDragPayload(event, QUEUE_DRAG_TYPE, payload);
              const row = event.currentTarget.closest('.queue-item');
              if (row instanceof HTMLElement) event.dataTransfer.setDragImage(row, 18, 18);
            }}
            onDragEnd={() => {
              setDragging([]);
              setDropTarget(null);
            }}
          >
            <Icon name="grip" size={14} />
          </span>
        ) : (
          <span className="queue-grip-spacer" aria-hidden="true" />
        )}
        <input
          type="checkbox"
          className="queue-check"
          checked={picked}
          aria-label="작업 선택"
          onChange={(event) =>
            toggleCheck(
              job.id,
              event.target.checked,
              (event.nativeEvent as Partial<globalThis.PointerEvent>).shiftKey === true,
            )
          }
        />
        <span className="state-badge">
          {orderNumber !== undefined
            ? `#${orderNumber} ${STATUS[job.status]}`
            : (STATUS[job.status] ?? job.status)}
        </span>
        <button
          className="queue-target"
          onClick={(event) => {
            if (selection.clickItem(event, job.id)) return;
            openJobTarget(job);
          }}
        >
          <b>{[job.projectName, job.emotionName].filter(Boolean).join(' · ')}</b>
          <small>
            v{job.variantIndex} · seed {job.seed} · 시도 {job.attempts}/{job.maxAttempts}
            {anlasText(job)}
          </small>
        </button>
        <div className="queue-item-actions">
          {queued && orderNumber !== 1 && (
            <button
              className="link-button"
              title="맨 앞으로 이동"
              onClick={() => void queueCommands.prioritize([job.id])}
            >
              맨 앞으로
            </button>
          )}
          {canRetry(job) && (
            <button className="link-button" onClick={() => void queueCommands.retryJobs([job.id])}>
              재시도
            </button>
          )}
          {isActive(job.status) && (
            <button
              className="link-button danger"
              onClick={() => void queueCommands.cancel(job.id)}
            >
              취소
            </button>
          )}
        </div>
        {job.error && <p>{job.error}</p>}
      </article>
    );
  };

  return (
    <div className="queue-jobs selectable" {...selection.containerProps}>
      {selection.selected.size > 0 && (
        <div className="queue-selection-bar">
          <b>선택 {selection.selected.size}개</b>
          {pickedQueued.length > 0 && (
            <button
              className="link-button"
              onClick={() => {
                void queueCommands.prioritize(pickedQueued);
                selection.clear();
              }}
            >
              맨 앞으로
            </button>
          )}
          {pickedRetryable.length > 0 && (
            <button
              className="link-button"
              onClick={() => {
                void queueCommands.retryJobs(pickedRetryable);
                selection.clear();
              }}
            >
              선택 재시도 ({pickedRetryable.length})
            </button>
          )}
          {pickedActive.length > 0 && (
            <button
              className="link-button danger"
              onClick={() => {
                void queueCommands.cancelMany(pickedActive);
                selection.clear();
              }}
            >
              선택 취소 ({pickedActive.length})
            </button>
          )}
          <button className="link-button" onClick={selection.clear}>
            선택 해제
          </button>
        </div>
      )}
      {activeJobs.length > 0 && (
        <div className="queue-group">
          <div className="queue-group-head">
            <span>실행 중 · 대기 중 ({activeJobs.length})</span>
            {queuedIds.length > 1 && (
              <button className="link-button" onClick={() => selection.selectAll(queuedIds)}>
                대기 모두 선택
              </button>
            )}
          </div>
          {activeJobs.map(renderRow)}
        </div>
      )}
      {finishedJobs.length > 0 && (
        <div className="queue-group">
          <div className="queue-group-head">
            <span>완료 · 실패 · 취소 ({finishedJobs.length})</span>
          </div>
          {finishedJobs.map(renderRow)}
        </div>
      )}
      {selection.boxElement}
    </div>
  );
}

/** 막대가 좁으면 글자를 숨기고 아이콘만 남는다(.slot-icon-button). */
function QueueAction(props: {
  icon: IconName;
  label: string;
  className?: string;
  onClick: () => void;
}) {
  return (
    <button
      className={`slot-icon-button ${props.className ?? ''}`}
      title={props.label}
      onClick={props.onClick}
    >
      <Icon name={props.icon} size={15} />
      <span>{props.label}</span>
    </button>
  );
}

export function QueueBar() {
  const shown = useLayout(queueBarShownOf);
  return shown ? <QueueBarContent /> : null;
}

function QueueBarContent() {
  const queue = useStore((state) => state.queue);
  const [open, setOpen] = useState(false);
  const [panelHeight, setPanelHeight] = useState<number | undefined>(readQueueHeight);
  const panelRef = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useQueueBarFit(summary);

  const { active, current, failed, finished, status, left } = summarizeQueue(queue);

  const onResizePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startY = event.clientY;
    const wasOpen = open;
    const startHeight = wasOpen
      ? (panelRef.current?.clientHeight ?? panelHeight ?? DEFAULT_QUEUE_HEIGHT)
      : 0;
    document.documentElement.classList.add('queue-resizing');
    let lastOpen = wasOpen;
    let lastHeight = panelHeight;
    let moved = false;

    const move = (moveEvent: globalThis.PointerEvent) => {
      const delta = startY - moveEvent.clientY;
      if (!moved && Math.abs(delta) < 3) return;
      moved = true;
      const raw = startHeight + delta;
      if (!wasOpen) {
        if (raw >= 28) {
          lastOpen = true;
          lastHeight = clampQueueHeight(raw);
          setOpen(true);
          setPanelHeight(lastHeight);
        } else {
          lastOpen = false;
          setOpen(false);
        }
        return;
      }
      if (raw < COLLAPSE_QUEUE_HEIGHT) {
        lastOpen = false;
        setOpen(false);
      } else {
        lastOpen = true;
        lastHeight = clampQueueHeight(raw);
        setOpen(true);
        setPanelHeight(lastHeight);
      }
    };

    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      document.documentElement.classList.remove('queue-resizing');
      if (moved && lastOpen && lastHeight !== undefined) writeQueueHeight(lastHeight);
    };

    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };

  const onResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowUp' ? 24 : event.key === 'ArrowDown' ? -24 : 0;
    if (!step) return;
    event.preventDefault();
    if (!open) {
      if (step > 0) {
        const next = clampQueueHeight(panelHeight ?? DEFAULT_QUEUE_HEIGHT);
        setOpen(true);
        setPanelHeight(next);
        writeQueueHeight(next);
      }
      return;
    }
    const base = panelRef.current?.clientHeight ?? panelHeight ?? DEFAULT_QUEUE_HEIGHT;
    const raw = base + step;
    if (raw < COLLAPSE_QUEUE_HEIGHT) {
      setOpen(false);
      return;
    }
    const next = clampQueueHeight(raw);
    setPanelHeight(next);
    writeQueueHeight(next);
  };

  return (
    <footer className={`queue-bar ${open ? 'open' : ''}`}>
      <div
        className="queue-resizer"
        role="separator"
        aria-orientation="horizontal"
        aria-label="생성 큐 높이 조절"
        aria-valuemin={MIN_QUEUE_HEIGHT}
        aria-valuemax={maxQueueHeight()}
        aria-valuenow={open ? (panelHeight ?? DEFAULT_QUEUE_HEIGHT) : 0}
        tabIndex={0}
        title="높이 조절"
        onPointerDown={onResizePointerDown}
        onDoubleClick={() => {
          setPanelHeight(undefined);
          writeQueueHeight(undefined);
          setOpen(true);
        }}
        onKeyDown={onResizeKeyDown}
      />
      {open && (
        <div
          ref={panelRef}
          className="queue-panel"
          style={panelHeight !== undefined ? { height: panelHeight, maxHeight: '75vh' } : undefined}
        >
          <QueueJobs />
        </div>
      )}
      <div ref={summary} className="queue-summary">
        <button className="queue-toggle" onClick={() => setOpen((value) => !value)}>
          {open ? '▼' : '▲'} <span className="queue-label">생성 큐</span>
        </button>
        {current && <StreamPreview jobIds={[current.id]} className="queue-preview" />}
        <span className="queue-status">
          {status}
          {left && <b> · {left}</b>}
          {failed > 0 && <b className="error-text"> · 실패 {failed}</b>}
        </span>
        <div className="header-spacer" />
        {active.length > 0 &&
          (queue.paused ? (
            <QueueAction icon="resume" label="재개" onClick={() => void queueCommands.resume()} />
          ) : (
            <QueueAction
              icon="pause"
              label="일시 중지"
              className="pause-solid"
              onClick={() => void queueCommands.pause()}
            />
          ))}
        {active.length > 0 && (
          <QueueAction
            icon="close"
            label="모두 취소"
            className="danger-solid"
            onClick={() => void queueCommands.cancelAll()}
          />
        )}
        {failed > 0 && (
          <QueueAction
            icon="refresh"
            label="실패 재시도"
            onClick={() => void queueCommands.retryFailed()}
          />
        )}
        {finished > 0 && !active.length && (
          <QueueAction
            icon="clear-list"
            label="기록 정리"
            className="link-button"
            onClick={() => void queueCommands.clearFinished()}
          />
        )}
        <BottomSlotTarget />
      </div>
    </footer>
  );
}
