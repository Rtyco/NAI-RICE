import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import type { RisuEditableLoreEntry } from '../../../../core/risu/types';
import { focusAndSelect } from '../../../components/focusAndSelect';
import { Icon } from '../../../components/Icon';
import {
  dragPayload,
  readDragPayload,
  writeDragPayload,
  type DragPayload,
} from '../../../components/listDrag';

const DRAG_TYPE = 'application/x-risu-lore';

export function RisuLorebookList({
  loreShown,
  isPhone,
  entries,
  filtered,
  filtering,
  query,
  enabledCount,
  visibleEnabledCount,
  visibleIds,
  activeUid,
  renamingUid,
  dragging,
  dropTargetUid,
  selectedSet,
  isPicked,
  containerProps,
  boxElement,
  onToggleLore,
  onAddEntry,
  onSetEntriesEnabled,
  onInvertVisibleEnabled,
  onQueryChange,
  onListKeyDown,
  onClickItem,
  onSelectUid,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onContextMenu,
  onDraggingChange,
  onDropTargetChange,
  onReorder,
  onToggleEntryEnabled,
  onRemoveMany,
  onInvertSelection,
  onClearSelection,
}: {
  loreShown: boolean;
  isPhone: boolean;
  entries: RisuEditableLoreEntry[];
  filtered: RisuEditableLoreEntry[];
  filtering: boolean;
  query: string;
  enabledCount: number;
  visibleEnabledCount: number;
  visibleIds: string[];
  activeUid?: string;
  renamingUid?: string;
  dragging: string[];
  dropTargetUid?: string;
  selectedSet: Set<string>;
  isPicked: (uid: string) => boolean;
  containerProps: Record<string, unknown>;
  boxElement: ReactNode;
  onToggleLore: () => void;
  onAddEntry: () => void;
  onSetEntriesEnabled: (uids: string[], enabled: boolean) => void;
  onInvertVisibleEnabled: () => void;
  onQueryChange: (value: string) => void;
  onListKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onClickItem: (event: MouseEvent, uid: string) => boolean;
  onSelectUid: (uid: string) => void;
  onStartRename: (uid: string) => void;
  onCommitRename: (uid: string, raw: string) => void;
  onCancelRename: () => void;
  onContextMenu: (event: MouseEvent, entry: RisuEditableLoreEntry) => void;
  onDraggingChange: (ids: string[]) => void;
  onDropTargetChange: (uid: string | undefined) => void;
  onReorder: (payload: DragPayload, targetUid: string) => void;
  onToggleEntryEnabled: (entry: RisuEditableLoreEntry, range: boolean) => void;
  onRemoveMany: (uids: string[]) => void;
  onInvertSelection: () => void;
  onClearSelection: () => void;
}) {
  return (
    <aside
      className={`risu-lore-list-pane ${loreShown ? '' : 'stage-hidden'}`}
      aria-label="로어북 항목 목록"
      aria-hidden={!loreShown}
      inert={!loreShown ? true : undefined}
    >
      <div className="risu-lore-top">
        <div className="risu-lore-head">
          <button
            type="button"
            className="icon-button"
            title="로어북 목록 접기"
            aria-label="로어북 목록 접기"
            onClick={onToggleLore}
          >
            <Icon name="chevron-left" size={16} />
          </button>
          <b>로어북</b>
          <small>
            {filtering
              ? `표시 ${visibleEnabledCount}/${filtered.length}`
              : `활성 ${enabledCount}/${entries.length}`}
          </small>
          <button type="button" className="accent with-icon" onClick={onAddEntry}>
            <Icon name="plus" size={12} /> 추가
          </button>
        </div>

        <div className="risu-lore-batch">
          <button
            type="button"
            className="link-button"
            disabled={visibleIds.length === 0 || visibleEnabledCount === visibleIds.length}
            onClick={() => onSetEntriesEnabled(visibleIds, true)}
          >
            모두 켜기
          </button>
          <button
            type="button"
            className="link-button"
            disabled={visibleEnabledCount === 0}
            onClick={() => onSetEntriesEnabled(visibleIds, false)}
          >
            모두 끄기
          </button>
          <button
            type="button"
            className="link-button"
            disabled={visibleIds.length === 0}
            onClick={onInvertVisibleEnabled}
          >
            반전
          </button>
        </div>

        <div className="risu-list-search">
          <Icon name="search" size={12} />
          <input
            type="search"
            value={query}
            placeholder="로어 검색…"
            aria-label="로어북 검색"
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                event.stopPropagation();
                onQueryChange('');
              }
            }}
          />
        </div>
      </div>

      <div
        className="risu-lore-items selectable"
        role="listbox"
        aria-label="로어북 항목"
        tabIndex={0}
        {...containerProps}
        onKeyDown={onListKeyDown}
      >
        {filtered.length === 0 ? (
          <p className="hint pad">
            {filtering ? (
              <>
                「{query.trim()}」 검색 결과가 없습니다.{' '}
                <button type="button" className="link-button" onClick={() => onQueryChange('')}>
                  검색 지우기
                </button>
              </>
            ) : (
              '로어북 항목이 없습니다.'
            )}
          </p>
        ) : (
          filtered.map((entry) => {
            const isSelected = activeUid === entry.uid;
            const picked = isPicked(entry.uid);
            const isRenaming = renamingUid === entry.uid;
            return (
              <div
                key={entry.uid}
                role="option"
                aria-selected={isSelected}
                data-select-id={entry.uid}
                draggable={!isRenaming}
                className={`risu-lore-item ${isSelected ? 'active' : ''} ${picked ? 'picked' : ''} ${entry.enabled ? '' : 'disabled'} ${dropTargetUid === entry.uid ? 'drop-target' : ''} ${dragging.includes(entry.uid) ? 'dragging' : ''}`}
                onClick={(event) => {
                  if (isRenaming) return;
                  if (!onClickItem(event, entry.uid)) {
                    onSelectUid(entry.uid);
                    if (isPhone && loreShown) onToggleLore();
                  }
                }}
                onDoubleClick={() => onStartRename(entry.uid)}
                onContextMenu={(event) => onContextMenu(event, entry)}
                onDragStart={(event) => {
                  const payload = dragPayload(
                    entry.uid,
                    selectedSet,
                    entries.map((item) => item.uid),
                  );
                  onDraggingChange(payload.ids);
                  writeDragPayload(event, DRAG_TYPE, payload);
                }}
                onDragEnd={() => {
                  onDraggingChange([]);
                  onDropTargetChange(undefined);
                }}
                onDragOver={(event) => {
                  if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
                  event.preventDefault();
                  onDropTargetChange(entry.uid);
                }}
                onDragLeave={() => {
                  if (dropTargetUid === entry.uid) onDropTargetChange(undefined);
                }}
                onDrop={(event) => {
                  const payload = readDragPayload(event, DRAG_TYPE);
                  onDropTargetChange(undefined);
                  if (!payload || payload.ids.includes(entry.uid)) return;
                  event.preventDefault();
                  event.stopPropagation();
                  onReorder(payload, entry.uid);
                }}
              >
                <input
                  type="checkbox"
                  checked={entry.enabled}
                  title="활성화"
                  aria-label={`${entry.name || '로어 항목'} 활성화`}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) =>
                    onToggleEntryEnabled(
                      entry,
                      (event.nativeEvent as Partial<globalThis.PointerEvent>).shiftKey === true,
                    )
                  }
                />
                <div className="risu-lore-item-text">
                  {isRenaming ? (
                    <input
                      className="library-item-rename"
                      defaultValue={entry.name}
                      aria-label="로어 항목 이름"
                      ref={focusAndSelect}
                      onClick={(event) => event.stopPropagation()}
                      onBlur={(event) => onCommitRename(entry.uid, event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter')
                          onCommitRename(entry.uid, event.currentTarget.value);
                        if (event.key === 'Escape') onCancelRename();
                      }}
                    />
                  ) : (
                    <>
                      <b>{entry.name || '(이름 없음)'}</b>
                      <small>
                        {entry.constant
                          ? '언제나 활성화'
                          : entry.keys.join(', ') || '활성화 키 없음'}
                      </small>
                    </>
                  )}
                </div>
              </div>
            );
          })
        )}
        {boxElement}
      </div>

      {selectedSet.size > 0 && (
        <div className="selection-bar">
          <span className="selection-count">
            {selectedSet.size}개<span className="bar-label"> 선택</span>
          </span>
          <button
            type="button"
            className="link-button"
            title="선택 항목 활성화"
            onClick={() => onSetEntriesEnabled([...selectedSet], true)}
          >
            켜기
          </button>
          <button
            type="button"
            className="link-button"
            title="선택 항목 비활성화"
            onClick={() => onSetEntriesEnabled([...selectedSet], false)}
          >
            끄기
          </button>
          <button
            type="button"
            className="with-icon danger-quiet"
            title="선택 항목 삭제"
            onClick={() => {
              onRemoveMany([...selectedSet]);
              onClearSelection();
            }}
          >
            <Icon name="trash" size={13} />
            <span className="bar-label">삭제</span>
          </button>
          <button
            type="button"
            className="link-button"
            title="선택 반전 (Ctrl+Shift+I)"
            onClick={onInvertSelection}
          >
            반전
          </button>
          <button
            type="button"
            className="link-button with-icon"
            title="선택 해제 (Esc)"
            onClick={onClearSelection}
          >
            <Icon name="close" size={13} />
          </button>
        </div>
      )}
    </aside>
  );
}
