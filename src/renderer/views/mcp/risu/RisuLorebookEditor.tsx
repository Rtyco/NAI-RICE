import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { moveNextToTarget, uniqueName } from '../../../../core/model/mutations';
import type { RisuCardSummary, RisuEditableLoreEntry } from '../../../../core/risu/types';
import { showContextMenu } from '../../../components/contextMenuStore';
import { focusAndSelect } from '../../../components/focusAndSelect';
import { Icon } from '../../../components/Icon';
import {
  dragPayload,
  readDragPayload,
  writeDragPayload,
  type DragPayload,
} from '../../../components/listDrag';
import { PanelResizer } from '../../../components/PanelResizer';
import { rangeBetween, useBoxSelection } from '../../../components/useBoxSelection';
import { appCapabilities } from '../../../desktop';
import { risuLoreShownOf, toggleRisuLore, useLayout } from '../../../layout';
import { saveRisuLorebook } from '../../../risuStore';
import { useShortcut } from '../../../useShortcut';

const DRAG_TYPE = 'application/x-risu-lore';

function renumberOrder(list: RisuEditableLoreEntry[]): RisuEditableLoreEntry[] {
  return list.map((entry, idx) => ({ ...entry, insertionOrder: (idx + 1) * 10 }));
}

export function RisuLorebookEditor({ summary }: { summary: RisuCardSummary }) {
  const [bookName, setBookName] = useState(summary.lorebookName);
  const [entries, setEntries] = useState<RisuEditableLoreEntry[]>(summary.loreEntries);
  const [query, setQuery] = useState('');
  const [selectedUid, setSelectedUid] = useState<string | undefined>(summary.loreEntries[0]?.uid);
  const [renamingUid, setRenamingUid] = useState<string | undefined>(undefined);
  const [dragging, setDragging] = useState<string[]>([]);
  const [dropTargetUid, setDropTargetUid] = useState<string | undefined>(undefined);
  const loreShown = useLayout(risuLoreShownOf);
  const isPhone = useLayout((state) => state.widthClass === 'phone');
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const checkAnchorRef = useRef<string | undefined>(undefined);
  const renameDoneRef = useRef(false);

  useEffect(() => {
    setBookName(summary.lorebookName);
    setEntries(summary.loreEntries);
    setSelectedUid((prev) =>
      summary.loreEntries.some((item) => item.uid === prev) ? prev : summary.loreEntries[0]?.uid,
    );
    setRenamingUid(undefined);
  }, [summary.sessionId, summary.lorebookName, summary.loreEntries]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const commit = (nextName: string, nextEntries: RisuEditableLoreEntry[]) => {
    setBookName(nextName);
    setEntries(nextEntries);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void saveRisuLorebook(nextName, nextEntries), 220);
  };

  const filtering = Boolean(query.trim());
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) =>
      `${entry.name} ${entry.keys.join(' ')} ${entry.content}`.toLowerCase().includes(q),
    );
  }, [entries, query]);

  const visibleIds = useMemo(() => filtered.map((entry) => entry.uid), [filtered]);
  const active = entries.find((item) => item.uid === selectedUid) ?? filtered[0];

  const enabledCount = useMemo(() => entries.filter((entry) => entry.enabled).length, [entries]);
  const visibleEnabledCount = useMemo(
    () => filtered.filter((entry) => entry.enabled).length,
    [filtered],
  );

  const removeMany = (uids: string[]) => {
    if (!uids.length) return;
    const targets = new Set(uids);
    const nextList = entries.filter((item) => !targets.has(item.uid));
    if (selectedUid && targets.has(selectedUid)) setSelectedUid(nextList[0]?.uid);
    commit(bookName, nextList);
  };

  const selection = useBoxSelection<HTMLDivElement>(visibleIds, removeMany, {
    selectAllKey: () => visibleIds,
  });

  const addEntry = () => {
    const uid = `new:${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const next: RisuEditableLoreEntry = {
      uid,
      name: uniqueName(
        `로어 항목 ${entries.length + 1}`,
        entries.map((item) => item.name),
      ),
      keys: [],
      secondaryKeys: [],
      content: '',
      enabled: true,
      constant: false,
      selective: false,
      useRegex: false,
      insertionOrder: 100,
    };
    const nextList = [...entries, next];
    setSelectedUid(uid);
    commit(bookName, nextList);
  };

  const duplicateEntry = (uid: string) => {
    const index = entries.findIndex((item) => item.uid === uid);
    if (index < 0) return;
    const source = entries[index];
    const copyUid = `copy:${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const copy: RisuEditableLoreEntry = {
      ...source,
      uid: copyUid,
      keys: [...source.keys],
      secondaryKeys: [...source.secondaryKeys],
      name: uniqueName(
        `${source.name || '로어 항목'} 복사본`,
        entries.map((item) => item.name),
      ),
    };
    const nextList = [...entries];
    nextList.splice(index + 1, 0, copy);
    setSelectedUid(copyUid);
    commit(bookName, renumberOrder(nextList));
  };

  const patchEntry = (uid: string, partial: Partial<RisuEditableLoreEntry>) => {
    commit(
      bookName,
      entries.map((item) => (item.uid === uid ? { ...item, ...partial } : item)),
    );
  };

  const setEntriesEnabled = (uids: string[], enabled: boolean) => {
    if (!uids.length) return;
    const targets = new Set(uids);
    commit(
      bookName,
      entries.map((item) => (targets.has(item.uid) ? { ...item, enabled } : item)),
    );
  };

  const invertVisibleEnabled = () => {
    if (!visibleIds.length) return;
    const targets = new Set(visibleIds);
    commit(
      bookName,
      entries.map((item) => (targets.has(item.uid) ? { ...item, enabled: !item.enabled } : item)),
    );
  };

  const enableOnlyEntry = (uid: string) => {
    commit(
      bookName,
      entries.map((item) => ({ ...item, enabled: item.uid === uid })),
    );
  };

  const toggleEntryEnabled = (entry: RisuEditableLoreEntry, range = false) => {
    const nextEnabled = !entry.enabled;
    if (range) {
      const slice = rangeBetween(visibleIds, checkAnchorRef.current ?? active?.uid, entry.uid);
      if (slice?.length) {
        checkAnchorRef.current = entry.uid;
        setEntriesEnabled(slice, nextEnabled);
        return;
      }
    }
    checkAnchorRef.current = entry.uid;
    patchEntry(entry.uid, { enabled: nextEnabled });
  };

  const reorderEntries = (payload: DragPayload, targetUid: string) => {
    const tagged = entries.map((item) => ({ ...item, id: item.uid }));
    const moved = moveNextToTarget(tagged, payload.ids, payload.grabbed, targetUid);
    if (!moved) return;
    const nextList = renumberOrder(
      moved.map((item) => {
        const rest = { ...item } as Partial<{ id: string }> & RisuEditableLoreEntry;
        delete rest.id;
        return rest;
      }),
    );
    commit(bookName, nextList);
  };

  const startRename = (uid: string) => {
    renameDoneRef.current = false;
    setRenamingUid(uid);
  };

  const commitRename = (uid: string, raw: string) => {
    if (renameDoneRef.current) return;
    renameDoneRef.current = true;
    setRenamingUid(undefined);
    const trimmed = raw.trim();
    const target = entries.find((item) => item.uid === uid);
    if (trimmed && target && trimmed !== target.name) {
      patchEntry(uid, { name: trimmed });
    }
  };

  useShortcut(
    'Ctrl+Shift+I',
    () => selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id))),
    visibleIds.length > 0,
  );
  useShortcut('Ctrl+J', () => active && duplicateEntry(active.uid), Boolean(active));
  useShortcut('Ctrl+Shift+D', () => active && duplicateEntry(active.uid), Boolean(active));
  useShortcut(
    'Delete',
    () => active && removeMany([active.uid]),
    !selection.selected.size && Boolean(active),
  );

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!filtered.length || renamingUid) return;
    const idx = active ? filtered.findIndex((item) => item.uid === active.uid) : -1;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedUid(filtered[Math.min(filtered.length - 1, idx + 1)].uid);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedUid(filtered[Math.max(0, idx === -1 ? 0 : idx - 1)].uid);
    } else if (event.key === ' ' && active) {
      event.preventDefault();
      toggleEntryEnabled(active, event.shiftKey);
    } else if (event.key === 'F2' && active) {
      event.preventDefault();
      event.stopPropagation();
      startRename(active.uid);
    }
  };

  const onEntryContextMenu = (event: MouseEvent, entry: RisuEditableLoreEntry) => {
    const picked = selection.isSelected(entry.uid);
    const targetIds = picked && selection.selected.size > 1 ? [...selection.selected] : [entry.uid];
    const multi = targetIds.length > 1;
    if (!picked) setSelectedUid(entry.uid);

    const isTouch =
      appCapabilities().runtime === 'web' || window.matchMedia?.('(pointer: coarse)').matches;
    const idx = entries.findIndex((item) => item.uid === entry.uid);
    const prev = idx > 0 ? entries[idx - 1] : undefined;
    const next = idx >= 0 && idx < entries.length - 1 ? entries[idx + 1] : undefined;

    showContextMenu(event, [
      {
        label: multi
          ? `선택한 ${targetIds.length}개 활성화`
          : entry.enabled
            ? '비활성화'
            : '활성화',
        accessKey: 'T',
        onSelect: () =>
          multi
            ? setEntriesEnabled(targetIds, true)
            : patchEntry(entry.uid, { enabled: !entry.enabled }),
      },
      ...(multi
        ? [
            {
              label: `선택한 ${targetIds.length}개 비활성화`,
              accessKey: 'E',
              onSelect: () => setEntriesEnabled(targetIds, false),
            },
          ]
        : [
            {
              label: '이 항목만 활성화',
              accessKey: 'O',
              onSelect: () => enableOnlyEntry(entry.uid),
            },
            {
              label: entry.constant ? '언제나 활성화 해제' : '언제나 활성화',
              accessKey: 'C',
              onSelect: () => patchEntry(entry.uid, { constant: !entry.constant }),
            },
            {
              label: '이름 바꾸기',
              accessKey: 'M',
              onSelect: () => startRename(entry.uid),
            },
            {
              label: '복제',
              accessKey: 'U',
              onSelect: () => duplicateEntry(entry.uid),
            },
          ]),
      'divider',
      {
        label: filtering ? '표시된 항목 모두 켜기' : '모두 켜기',
        accessKey: 'A',
        disabled: visibleIds.length === 0 || visibleEnabledCount === visibleIds.length,
        onSelect: () => setEntriesEnabled(visibleIds, true),
      },
      {
        label: filtering ? '표시된 항목 모두 끄기' : '모두 끄기',
        accessKey: 'B',
        disabled: visibleEnabledCount === 0,
        onSelect: () => setEntriesEnabled(visibleIds, false),
      },
      {
        label: '활성 상태 반전',
        accessKey: 'I',
        disabled: visibleIds.length === 0,
        onSelect: invertVisibleEnabled,
      },
      ...(isTouch && !filtering && entries.length >= 2 && !multi
        ? [
            'divider' as const,
            {
              label: '위로 이동',
              disabled: !prev,
              onSelect: () =>
                prev && reorderEntries({ ids: [entry.uid], grabbed: entry.uid }, prev.uid),
            },
            {
              label: '아래로 이동',
              disabled: !next,
              onSelect: () =>
                next && reorderEntries({ ids: [entry.uid], grabbed: entry.uid }, next.uid),
            },
          ]
        : []),
      'divider',
      {
        label: multi ? `선택한 ${targetIds.length}개 삭제` : '삭제',
        accessKey: 'D',
        danger: true,
        onSelect: () => {
          removeMany(targetIds);
          if (multi) selection.clear();
        },
      },
    ]);
  };

  return (
    <div className={`risu-lore-split ${loreShown ? '' : 'lore-hidden'}`}>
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
              onClick={toggleRisuLore}
            >
              <Icon name="chevron-left" size={16} />
            </button>
            <b>로어북</b>
            <small>
              {filtering
                ? `표시 ${visibleEnabledCount}/${filtered.length}`
                : `활성 ${enabledCount}/${entries.length}`}
            </small>
            <button type="button" className="accent with-icon" onClick={addEntry}>
              <Icon name="plus" size={12} /> 추가
            </button>
          </div>

          <div className="risu-lore-batch">
            <button
              type="button"
              className="link-button"
              disabled={visibleIds.length === 0 || visibleEnabledCount === visibleIds.length}
              onClick={() => setEntriesEnabled(visibleIds, true)}
            >
              모두 켜기
            </button>
            <button
              type="button"
              className="link-button"
              disabled={visibleEnabledCount === 0}
              onClick={() => setEntriesEnabled(visibleIds, false)}
            >
              모두 끄기
            </button>
            <button
              type="button"
              className="link-button"
              disabled={visibleIds.length === 0}
              onClick={invertVisibleEnabled}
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
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery('');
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
          {...selection.containerProps}
          onKeyDown={onListKeyDown}
        >
          {filtered.length === 0 ? (
            <p className="hint pad">
              {filtering ? (
                <>
                  「{query.trim()}」 검색 결과가 없습니다.{' '}
                  <button type="button" className="link-button" onClick={() => setQuery('')}>
                    검색 지우기
                  </button>
                </>
              ) : (
                '로어북 항목이 없습니다.'
              )}
            </p>
          ) : (
            filtered.map((entry) => {
              const isSelected = active?.uid === entry.uid;
              const isPicked = selection.isSelected(entry.uid);
              const isRenaming = renamingUid === entry.uid;
              return (
                <div
                  key={entry.uid}
                  role="option"
                  aria-selected={isSelected}
                  data-select-id={entry.uid}
                  draggable={!isRenaming}
                  className={`risu-lore-item ${isSelected ? 'active' : ''} ${isPicked ? 'picked' : ''} ${entry.enabled ? '' : 'disabled'} ${dropTargetUid === entry.uid ? 'drop-target' : ''} ${dragging.includes(entry.uid) ? 'dragging' : ''}`}
                  onClick={(event) => {
                    if (isRenaming) return;
                    if (!selection.clickItem(event, entry.uid)) {
                      setSelectedUid(entry.uid);
                      if (isPhone && loreShown) toggleRisuLore();
                    }
                  }}
                  onDoubleClick={() => startRename(entry.uid)}
                  onContextMenu={(event) => onEntryContextMenu(event, entry)}
                  onDragStart={(event) => {
                    const payload = dragPayload(
                      entry.uid,
                      selection.selected,
                      entries.map((item) => item.uid),
                    );
                    setDragging(payload.ids);
                    writeDragPayload(event, DRAG_TYPE, payload);
                  }}
                  onDragEnd={() => {
                    setDragging([]);
                    setDropTargetUid(undefined);
                  }}
                  onDragOver={(event) => {
                    if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
                    event.preventDefault();
                    setDropTargetUid(entry.uid);
                  }}
                  onDragLeave={() =>
                    setDropTargetUid((cur) => (cur === entry.uid ? undefined : cur))
                  }
                  onDrop={(event) => {
                    const payload = readDragPayload(event, DRAG_TYPE);
                    setDropTargetUid(undefined);
                    if (!payload || payload.ids.includes(entry.uid)) return;
                    event.preventDefault();
                    event.stopPropagation();
                    reorderEntries(payload, entry.uid);
                  }}
                >
                  <input
                    type="checkbox"
                    checked={entry.enabled}
                    title="활성화"
                    aria-label={`${entry.name || '로어 항목'} 활성화`}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) =>
                      toggleEntryEnabled(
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
                        onBlur={(event) => commitRename(entry.uid, event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter')
                            commitRename(entry.uid, event.currentTarget.value);
                          if (event.key === 'Escape') {
                            renameDoneRef.current = true;
                            setRenamingUid(undefined);
                          }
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
          {selection.boxElement}
        </div>

        {selection.selected.size > 0 && (
          <div className="selection-bar">
            <span className="selection-count">
              {selection.selected.size}개<span className="bar-label"> 선택</span>
            </span>
            <button
              type="button"
              className="link-button"
              title="선택 항목 활성화"
              onClick={() => setEntriesEnabled([...selection.selected], true)}
            >
              켜기
            </button>
            <button
              type="button"
              className="link-button"
              title="선택 항목 비활성화"
              onClick={() => setEntriesEnabled([...selection.selected], false)}
            >
              끄기
            </button>
            <button
              type="button"
              className="with-icon danger-quiet"
              title="선택 항목 삭제"
              onClick={() => {
                removeMany([...selection.selected]);
                selection.clear();
              }}
            >
              <Icon name="trash" size={13} />
              <span className="bar-label">삭제</span>
            </button>
            <button
              type="button"
              className="link-button"
              title="선택 반전 (Ctrl+Shift+I)"
              onClick={() =>
                selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id)))
              }
            >
              반전
            </button>
            <button
              type="button"
              className="link-button with-icon"
              title="선택 해제 (Esc)"
              onClick={selection.clear}
            >
              <Icon name="close" size={13} />
            </button>
          </div>
        )}
      </aside>

      {loreShown && <PanelResizer panel="risu-lore" />}

      <div className="risu-lore-detail-pane">
        <div className="risu-lore-book-row">
          {!loreShown && (
            <button
              type="button"
              className={isPhone ? 'with-icon' : 'icon-button'}
              title="로어북 목록 펼치기"
              aria-label="로어북 목록 펼치기"
              onClick={toggleRisuLore}
            >
              <Icon name={isPhone ? 'chevron-left' : 'chevron'} size={15} />
              {isPhone && <span>목록 ({entries.length})</span>}
            </button>
          )}
          <label className="field">
            <span>로어북 이름</span>
            <input
              type="text"
              value={bookName}
              onChange={(event) => commit(event.target.value, entries)}
            />
          </label>
        </div>

        {active ? (
          <>
            <div className="risu-section-head">
              <b>항목 편집</b>
              <div className="risu-lore-detail-actions">
                <button
                  type="button"
                  className="link-button with-icon"
                  title="복제 (Ctrl+J)"
                  onClick={() => duplicateEntry(active.uid)}
                >
                  <Icon name="copy" size={12} /> 복제
                </button>
                <button
                  type="button"
                  className="link-button danger with-icon"
                  onClick={() => removeMany([active.uid])}
                >
                  <Icon name="trash" size={12} /> 삭제
                </button>
              </div>
            </div>
            <div className="three-column-fields">
              <label className="field">
                <span>이름</span>
                <input
                  type="text"
                  value={active.name}
                  onChange={(event) => patchEntry(active.uid, { name: event.target.value })}
                />
              </label>
              <label className="field">
                <span>배치 순서</span>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  value={active.insertionOrder}
                  onChange={(event) =>
                    patchEntry(active.uid, { insertionOrder: Number(event.target.value) || 0 })
                  }
                />
              </label>
              <label className="field">
                <span>발동 확률</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  placeholder="100%"
                  value={active.activationPercent ?? ''}
                  onChange={(event) => {
                    const raw = event.target.value.trim();
                    if (!raw) {
                      patchEntry(active.uid, { activationPercent: undefined });
                      return;
                    }
                    const parsed = Math.max(0, Math.min(100, Number(raw) || 0));
                    patchEntry(active.uid, { activationPercent: parsed });
                  }}
                />
              </label>
            </div>
            {!active.constant && (
              <>
                <label className="field">
                  <span>활성화 키</span>
                  <input
                    type="text"
                    value={active.keys.join(', ')}
                    placeholder='","로 구분 (예: 의상, 드레스, dress)'
                    onChange={(event) =>
                      patchEntry(active.uid, {
                        keys: event.target.value
                          .split(',')
                          .map((k) => k.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                </label>
                {active.selective && !active.useRegex && (
                  <label className="field">
                    <span>두번째 키</span>
                    <input
                      type="text"
                      value={active.secondaryKeys.join(', ')}
                      placeholder='","로 구분'
                      onChange={(event) =>
                        patchEntry(active.uid, {
                          secondaryKeys: event.target.value
                            .split(',')
                            .map((k) => k.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                  </label>
                )}
              </>
            )}
            <div className="risu-lore-flags">
              <label>
                <input
                  type="checkbox"
                  checked={active.enabled}
                  onChange={(event) => patchEntry(active.uid, { enabled: event.target.checked })}
                />
                <span>활성화</span>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={active.constant}
                  onChange={(event) => patchEntry(active.uid, { constant: event.target.checked })}
                />
                <span>언제나 활성화</span>
              </label>
              {!active.constant && !active.useRegex && (
                <label>
                  <input
                    type="checkbox"
                    checked={active.selective}
                    onChange={(event) =>
                      patchEntry(active.uid, { selective: event.target.checked })
                    }
                  />
                  <span>멀티플 키</span>
                </label>
              )}
              {!active.constant && (
                <label>
                  <input
                    type="checkbox"
                    checked={active.useRegex}
                    onChange={(event) =>
                      patchEntry(active.uid, {
                        useRegex: event.target.checked,
                        ...(event.target.checked ? { selective: false } : {}),
                      })
                    }
                  />
                  <span>정규식 사용</span>
                </label>
              )}
            </div>
            <label className="field risu-lore-content">
              <span>프롬프트</span>
              <textarea
                rows={12}
                value={active.content}
                onChange={(event) => patchEntry(active.uid, { content: event.target.value })}
              />
            </label>
          </>
        ) : (
          <p className="hint">항목이 없습니다.</p>
        )}
      </div>
    </div>
  );
}
