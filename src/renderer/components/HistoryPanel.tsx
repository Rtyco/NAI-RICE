import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { GenerationSummary } from '../../core/domain/types';
import { isActive } from '../../core/jobs/JobLifecycle';
import { deleteResults, openResultsExportDialog } from '../generationOps';
import { historyShownOf, setPeek, toggleHistory, useLayout } from '../layout';
import { appCapabilities } from '../desktop';
import { copyResultImage, revealResult } from '../resultActions';
import { projectMedia, showResult, useStore } from '../store';
import { Icon } from './Icon';
import { showResultMenu } from './resultMenu';
import { StreamPreview } from './StreamPreview';
import { useBoxSelection } from './useBoxSelection';

const NO_RECORDS: GenerationSummary[] = [];
// 결과가 수천 장이어도 처음 그리기가 무겁지 않게 나눠 붙인다.
const PAGE = 120;

function describe(record: GenerationSummary): string {
  return [
    record.emotionName,
    record.kind === 'augment' ? '디렉터 툴' : `seed ${record.seed}`,
    new Date(record.createdAt).toLocaleString(),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function HistoryPanel({ projectId }: { projectId: string }) {
  const collapsed = useLayout((state) => !historyShownOf(state));
  const peeking = useLayout(
    (state) => state.peek === 'right' && (!state.peekPart || state.peekPart === 'history'),
  );
  const allRecords = useStore((state) => state.generations[projectId]) ?? NO_RECORDS;
  const shownId = useStore((state) =>
    state.shownResult?.projectId === projectId ? state.shownResult.id : undefined,
  );
  const favorites = useStore(
    useShallow((state) =>
      Object.values(
        state.library?.projects.find((project) => project.id === projectId)?.favorites ?? {},
      ),
    ),
  );
  const running = useStore(
    useShallow((state) =>
      state.queue.jobs
        .filter((job) => job.projectId === projectId && job.status === 'generating')
        .map((job) => job.id),
    ),
  );
  const waiting = useStore(
    (state) =>
      state.queue.jobs.filter((job) => job.projectId === projectId && isActive(job.status)).length,
  );
  const records = useMemo(
    () => [...allRecords].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [allRecords],
  );
  const [limit, setLimit] = useState(PAGE);
  const shownRecords = useMemo(() => records.slice(0, limit), [records, limit]);
  const removeMany = (ids: string[]) =>
    void deleteResults(
      projectId,
      records.filter((record) => ids.includes(record.id)),
    );
  const picking = useBoxSelection<HTMLDivElement>(
    shownRecords.map((record) => record.id),
    removeMany,
    { allowOnItems: true },
  );
  const list = picking.containerProps.ref;

  useEffect(() => {
    list.current?.querySelector('.history-item.selected')?.scrollIntoView({ block: 'nearest' });
  }, [shownId, list]);

  const menu = (event: MouseEvent, record: GenerationSummary) => {
    const multi = picking.selected.size > 1 && picking.isSelected(record.id);
    if (multi) {
      return showResultMenu(event, [
        {
          label: `선택한 ${picking.selected.size}장 내보내기`,
          icon: 'export',
          group: 'file',
          accessKey: 'X',
          onSelect: () => openResultsExportDialog(projectId, records, [...picking.selected]),
        },
        {
          label: `선택한 ${picking.selected.size}장 삭제`,
          icon: 'trash',
          group: 'delete',
          accessKey: 'D',
          onSelect: () => {
            removeMany([...picking.selected]);
            picking.clear();
          },
        },
      ]);
    }
    if (picking.selected.size && !picking.isSelected(record.id)) picking.clear();
    return showResultMenu(event, [
      {
        label: '보기',
        icon: 'images',
        group: 'main',
        accessKey: 'V',
        onSelect: () => showResult(record),
      },
      {
        label: '이미지 복사',
        icon: 'copy',
        group: 'file',
        accessKey: 'C',
        onSelect: () => copyResultImage(projectId, record),
      },
      ...(appCapabilities().canOpenFolders
        ? [
            {
              label: '폴더에서 보기',
              icon: 'folder' as const,
              group: 'file' as const,
              accessKey: 'E',
              onSelect: () => revealResult(projectId, record),
            },
          ]
        : []),
      {
        label: '이 결과 삭제',
        icon: 'trash',
        group: 'delete',
        accessKey: 'D',
        onSelect: () => void deleteResults(projectId, [record]),
      },
    ]);
  };

  if (collapsed && !peeking) return null;
  return (
    <aside className={`history-panel ${collapsed ? 'stage-hidden' : ''}`} aria-label="히스토리">
      <button className="history-head" title="히스토리 접기 (F8)" onClick={toggleHistory}>
        <b>히스토리</b>
        <small>{records.length}</small>
        <Icon name="chevron" size={16} />
      </button>
      <div className="history-list selectable" {...picking.containerProps}>
        {running.length > 0 && <StreamPreview jobIds={running} className="history-live" />}
        {waiting > 0 && <span className="history-waiting">생성 대기 {waiting}</span>}
        {shownRecords.map((record) => (
          <button
            key={record.id}
            data-select-id={record.id}
            className={`history-item ${record.id === shownId ? 'selected' : ''} ${picking.isSelected(record.id) ? 'picked' : ''}`}
            title={describe(record)}
            onClick={(event) => {
              if (picking.clickItem(event, record.id)) return;
              showResult(record);
              if (
                useLayout.getState().widthClass === 'phone' &&
                useLayout.getState().peek === 'right'
              )
                setPeek();
            }}
            onContextMenu={(event) => menu(event, record)}
          >
            <img
              src={projectMedia(projectId, record.thumbFile ?? record.file)}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
            />
            {favorites.includes(record.id) && <span className="card-favorite">★</span>}
          </button>
        ))}
        {records.length > limit && (
          <button className="link-button history-more" onClick={() => setLimit(limit + PAGE)}>
            더 보기 ({records.length - limit}장)
          </button>
        )}
        {!records.length && !waiting && <p className="hint">결과가 없습니다.</p>}
        {picking.boxElement}
      </div>
      {picking.selected.size > 0 && (
        <div className="history-selection-bar">
          <span>{picking.selected.size}장 선택</span>
          <button
            className="link-button"
            onClick={() => openResultsExportDialog(projectId, records, [...picking.selected])}
          >
            내보내기
          </button>
          <button
            className="link-button danger"
            onClick={() => {
              removeMany([...picking.selected]);
              picking.clear();
            }}
          >
            삭제
          </button>
          <button
            className="link-button"
            onClick={() =>
              picking.selectAll(
                shownRecords
                  .filter((record) => !picking.isSelected(record.id))
                  .map((record) => record.id),
              )
            }
          >
            반전
          </button>
          <button className="link-button" onClick={picking.clear}>
            해제
          </button>
        </div>
      )}
    </aside>
  );
}

/** 접힌 패널은 자리가 없어 화면 머리줄에서 다시 연다. */
export function HistoryToggle() {
  const collapsed = useLayout((state) => !historyShownOf(state));
  if (!collapsed) return null;
  return (
    <button
      className="icon-button"
      aria-label="히스토리 열기"
      title="히스토리 열기 (F8)"
      data-panel-toggle
      onClick={toggleHistory}
    >
      <Icon name="panel-right" size={18} />
    </button>
  );
}
