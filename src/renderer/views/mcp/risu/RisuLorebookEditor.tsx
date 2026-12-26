import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { moveNextToTarget, uniqueName } from '../../../../core/model/mutations';
import type { RisuCardSummary, RisuEditableLoreEntry } from '../../../../core/risu/types';
import { showContextMenu } from '../../../components/contextMenuStore';
import type { DragPayload } from '../../../components/listDrag';
import { PanelResizer } from '../../../components/PanelResizer';
import { rangeBetween, useBoxSelection } from '../../../components/useBoxSelection';
import { appCapabilities } from '../../../desktop';
import { risuLoreShownOf, toggleRisuLore, useLayout } from '../../../layout';
import { saveRisuLorebook } from '../../../risuStore';
import { useShortcut } from '../../../useShortcut';
import { RisuLorebookDetail } from './RisuLorebookDetail';
import { RisuLorebookList } from './RisuLorebookList';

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
    if (appCapabilities().runtime === 'web') return void saveRisuLorebook(nextName, nextEntries);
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
    setSelectedUid(uid);
    commit(bookName, [...entries, next]);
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
      <RisuLorebookList
        loreShown={loreShown}
        isPhone={isPhone}
        entries={entries}
        filtered={filtered}
        filtering={filtering}
        query={query}
        enabledCount={enabledCount}
        visibleEnabledCount={visibleEnabledCount}
        visibleIds={visibleIds}
        activeUid={active?.uid}
        renamingUid={renamingUid}
        dragging={dragging}
        dropTargetUid={dropTargetUid}
        selectedSet={selection.selected}
        isPicked={selection.isSelected}
        containerProps={selection.containerProps}
        boxElement={selection.boxElement}
        onToggleLore={toggleRisuLore}
        onAddEntry={addEntry}
        onSetEntriesEnabled={setEntriesEnabled}
        onInvertVisibleEnabled={invertVisibleEnabled}
        onQueryChange={setQuery}
        onListKeyDown={onListKeyDown}
        onClickItem={selection.clickItem}
        onSelectUid={setSelectedUid}
        onStartRename={startRename}
        onCommitRename={commitRename}
        onCancelRename={() => {
          renameDoneRef.current = true;
          setRenamingUid(undefined);
        }}
        onContextMenu={onEntryContextMenu}
        onDraggingChange={setDragging}
        onDropTargetChange={setDropTargetUid}
        onReorder={reorderEntries}
        onToggleEntryEnabled={toggleEntryEnabled}
        onRemoveMany={removeMany}
        onInvertSelection={() =>
          selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id)))
        }
        onClearSelection={selection.clear}
      />

      {loreShown && <PanelResizer panel="risu-lore" />}

      <RisuLorebookDetail
        loreShown={loreShown}
        isPhone={isPhone}
        totalCount={entries.length}
        bookName={bookName}
        active={active}
        onToggleLore={toggleRisuLore}
        onBookNameChange={(nextName) => commit(nextName, entries)}
        onPatchEntry={patchEntry}
        onDuplicate={duplicateEntry}
        onRemove={(uid) => removeMany([uid])}
      />
    </div>
  );
}
