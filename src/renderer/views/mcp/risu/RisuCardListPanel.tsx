import { useMemo, useState, type KeyboardEvent } from 'react';
import type { Library } from '../../../../core/domain/types';
import { listRows, newFolderName, setFolderColor } from '../../../../core/model/folders';
import type { RisuCardListItem } from '../../../../core/risu/types';
import { Icon } from '../../../components/Icon';
import { dragPayload } from '../../../components/listDrag';
import { IconFolder, ListFolder } from '../../../components/ListFolder';
import { folderKey, useFoldedFolders, useGroupTarget } from '../../../components/listFolders';
import { ListRow } from '../../../components/ListRow';
import { Menu } from '../../../components/ui';
import { useBoxSelection } from '../../../components/useBoxSelection';
import { appCapabilities } from '../../../desktop';
import { cycleRisuList, risuListStageOf, setPeek, stageTitle, useLayout } from '../../../layout';
import { usePanelCompact } from '../../../panelWidths';
import { projectAvatarUrl } from '../../../projectOps';
import {
  attachOpenRisuCardToAgent,
  createNewRisuCard,
  duplicateRisuCard,
  exportRisuCard,
  groupRisuCardsIntoFolder,
  moveRisuCardsIntoFolder,
  openRisuCardFromDialog,
  renameRisuCard,
  renameRisuCardFolder,
  reorderRisuCards,
  restoreRisuCardLayout,
  selectRisuCard,
  setRisuCardsFolder,
  ungroupRisuCardFolder,
  useRisuStore,
} from '../../../risuStore';
import { toast, toggleFolder, updateLibrary, useStore } from '../../../store';
import { useShortcut } from '../../../useShortcut';

const DRAG_TYPE = 'application/x-risu-card';
const FOLDER_SCOPE = 'risuCards' as const;

export function RisuCardListPanel({
  cards,
  activeCardId,
  busy,
  library,
  sheetMenuItems,
  ownsBulkShortcuts = true,
  onDeleteCards,
}: {
  cards: RisuCardListItem[];
  activeCardId?: string;
  busy: boolean;
  library: Library | null;
  sheetMenuItems: Array<{ label: string; onSelect: () => void } | 'divider'>;
  ownsBulkShortcuts?: boolean;
  onDeleteCards: (targets: RisuCardListItem[]) => void;
}) {
  const stage = useLayout(risuListStageOf);
  const peek = useLayout((state) => state.peek);
  const peekPart = useLayout((state) => state.peekPart);
  const hiddenAndClosed =
    stage === 'hidden' && !(peek === 'left' && (!peekPart || peekPart === 'leftPanel'));
  const collapsed = usePanelCompact('risu-list');
  const cardAvatars = useRisuStore((state) => state.cardAvatars);
  const [query, setQuery] = useState('');
  const [dragging, setDragging] = useState<string[]>([]);
  const [renamingFolder, setRenamingFolder] = useState<string>();
  const listTitle = stageTitle('Risu 카드 목록', 'risuListStage', stage, 'F7');

  const isFolded = useFoldedFolders(FOLDER_SCOPE);
  const filtering = Boolean(query.trim());

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return cards;
    return cards.filter((card) => {
      const charName = card.source?.characterId
        ? (library?.characters.find((c) => c.id === card.source!.characterId)?.name ?? '')
        : '';
      return `${card.name} ${card.sourceName} ${card.folder ?? ''} ${card.source?.folder ?? ''} ${charName}`
        .toLowerCase()
        .includes(q);
    });
  }, [cards, query, library]);

  const rows = useMemo(
    () => (filtering ? filtered.map((item) => ({ kind: 'item' as const, item })) : listRows(cards)),
    [filtering, filtered, cards],
  );

  // 접힌 폴더 안은 건너뛴다.
  const visibleIds = useMemo(
    () =>
      rows.flatMap((row) =>
        row.kind === 'item'
          ? [row.item.id]
          : isFolded(row.name)
            ? []
            : row.items.map((item) => item.id),
      ),
    [rows, isFolded],
  );

  const removeMany = (ids: string[]) => {
    const targets = cards.filter((card) => ids.includes(card.id));
    if (targets.length) onDeleteCards(targets);
  };

  const selection = useBoxSelection<HTMLElement>(
    visibleIds,
    removeMany,
    ownsBulkShortcuts ? { selectAllKey: () => (collapsed ? [] : visibleIds) } : {},
  );

  const group = (ids: string[]) => {
    const currentCards = useRisuStore.getState().cards;
    const name = newFolderName(currentCards);
    if (!currentCards.some((item) => item.folder === name)) {
      updateLibrary((current) => setFolderColor(current, FOLDER_SCOPE, name, undefined));
    }
    void groupRisuCardsIntoFolder(ids, name);
    toggleFolder(folderKey(FOLDER_SCOPE, name), false);
    selection.clear();
    setRenamingFolder(name);
  };

  const touch = useGroupTarget({
    picked: () => (collapsed ? [] : [...selection.selected]),
    current: () => (collapsed ? undefined : activeCardId),
    group,
  });

  const selectAndCloseOverlay = (cardId: string) => {
    if (cardId !== activeCardId) void selectRisuCard(cardId);
    if (useLayout.getState().peek === 'left') setPeek(undefined);
  };

  const step = (offset: number) => {
    if (!visibleIds.length) return;
    const idx = activeCardId ? visibleIds.indexOf(activeCardId) : -1;
    const next =
      idx < 0
        ? visibleIds[offset > 0 ? 0 : visibleIds.length - 1]
        : visibleIds[Math.max(0, Math.min(visibleIds.length - 1, idx + offset))];
    if (next) selectAndCloseOverlay(next);
  };

  const duplicateActive = () => {
    if (activeCardId) void duplicateRisuCard(activeCardId);
  };

  useShortcut('Alt+ArrowUp', () => step(-1));
  useShortcut('Alt+ArrowDown', () => step(1));
  useShortcut('Ctrl+Shift+N', () => void createNewRisuCard());
  useShortcut('Ctrl+Shift+D', duplicateActive, ownsBulkShortcuts);
  useShortcut('Ctrl+J', duplicateActive, ownsBulkShortcuts);
  useShortcut(
    'Ctrl+Shift+I',
    () => selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id))),
    ownsBulkShortcuts && !collapsed && visibleIds.length > 0,
  );
  // 여러 개를 고른 동안의 Delete는 useBoxSelection이 처리한다.
  useShortcut(
    'Delete',
    () => {
      const target = cards.find((card) => card.id === activeCardId);
      if (target) onDeleteCards([target]);
    },
    ownsBulkShortcuts && !selection.selected.size && Boolean(activeCardId),
  );

  const avatarOf = (card: RisuCardListItem): string | undefined => {
    if (cardAvatars[card.id]) return cardAvatars[card.id];
    if (!library) return undefined;
    if (card.source?.projectId) {
      const proj = library.projects.find((item) => item.id === card.source!.projectId);
      if (proj) return projectAvatarUrl(library, proj);
    }
    if (card.source?.characterId) {
      const proj = library.projects.find((item) =>
        item.characters.some((slot) => slot.characterId === card.source!.characterId),
      );
      if (proj) return projectAvatarUrl(library, proj);
    }
    return undefined;
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!visibleIds.length) return;
    const ctrl = (event.ctrlKey || event.metaKey) && !event.altKey;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      step(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      step(-1);
    } else if (event.key === ' ' && activeCardId && !collapsed) {
      event.preventDefault();
      const next = new Set(selection.selected);
      if (next.has(activeCardId)) next.delete(activeCardId);
      else next.add(activeCardId);
      selection.selectAll([...next]);
    } else if (
      !ownsBulkShortcuts &&
      ctrl &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'a' &&
      !collapsed
    ) {
      event.preventDefault();
      selection.selectAll(visibleIds);
    } else if (
      !ownsBulkShortcuts &&
      ctrl &&
      event.shiftKey &&
      event.key.toLowerCase() === 'i' &&
      !collapsed
    ) {
      event.preventDefault();
      selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id)));
    } else if (
      !ownsBulkShortcuts &&
      ctrl &&
      (event.key.toLowerCase() === 'j' || (event.shiftKey && event.key.toLowerCase() === 'd'))
    ) {
      event.preventDefault();
      duplicateActive();
    } else if (
      !ownsBulkShortcuts &&
      event.key === 'Delete' &&
      !selection.selected.size &&
      activeCardId
    ) {
      const target = cards.find((card) => card.id === activeCardId);
      if (target) {
        event.preventDefault();
        onDeleteCards([target]);
      }
    }
  };

  const exportCardFromMenu = (cardId: string, format: 'charx' | 'png' | 'json') => {
    void selectRisuCard(cardId).then((ok) => {
      if (ok) void exportRisuCard(format);
    });
  };

  const renderCard = (card: RisuCardListItem) => {
    const picked = !collapsed && selection.isSelected(card.id);
    const thumb = avatarOf(card);
    const sourceCharName = card.source?.characterId
      ? library?.characters.find((c) => c.id === card.source!.characterId)?.name
      : undefined;
    const sourceBadge = card.source?.folder || sourceCharName;
    const subtitle = `${card.format.toUpperCase()} · 로어 ${card.loreCount} · 에셋 ${card.imageAssetCount}${sourceBadge ? ` · ${sourceBadge}` : ''}`;

    const touchMove = (() => {
      const isTouch =
        appCapabilities().runtime === 'web' || window.matchMedia?.('(pointer: coarse)').matches;
      if (!isTouch || filtering || cards.length < 2) return {};
      const index = cards.findIndex((entry) => entry.id === card.id);
      const prev = index > 0 ? cards[index - 1] : undefined;
      const next = index >= 0 && index < cards.length - 1 ? cards[index + 1] : undefined;
      return {
        moveUp: prev ? () => void reorderRisuCards([card.id], card.id, prev.id, false) : undefined,
        moveDown: next
          ? () => void reorderRisuCards([card.id], card.id, next.id, false)
          : undefined,
      };
    })();

    return (
      <ListRow
        key={card.id}
        id={card.id}
        name={card.name}
        avatar={
          <span className="avatar">
            {thumb ? <img src={thumb} alt="" draggable={false} /> : card.name.slice(0, 1) || '?'}
          </span>
        }
        subtitle={subtitle}
        badge={
          card.dirty ? (
            <span className="risu-dirty-dot" title="내보내지 않은 수정 있음" />
          ) : undefined
        }
        renameLabel="카드 이름"
        deleteTitle="목록에서 제거"
        collapsed={collapsed}
        active={card.id === activeCardId}
        dragType={DRAG_TYPE}
        dragging={dragging.includes(card.id)}
        startDrag={(id) => {
          const payload = dragPayload(
            id,
            selection.selected,
            cards.map((entry) => entry.id),
          );
          setDragging(payload.ids);
          return payload;
        }}
        endDrag={() => setDragging([])}
        dropHere={(payload) =>
          void reorderRisuCards(payload.ids, payload.grabbed, card.id, Boolean(payload.folder))
        }
        picked={picked}
        onPick={(event) => selection.clickItem(event, card.id)}
        open={() => selectAndCloseOverlay(card.id)}
        rename={(name) => void renameRisuCard(card.id, name)}
        remove={() => onDeleteCards([card])}
        menu={{
          extraTop: appCapabilities().agentAvailable
            ? [
                {
                  label: '에이전트에 첨부',
                  accessKey: 'A',
                  onSelect: () =>
                    void selectRisuCard(card.id).then((ok) => {
                      if (ok) void attachOpenRisuCardToAgent();
                    }),
                },
              ]
            : [],
          duplicate: () => void duplicateRisuCard(card.id),
          exports: [
            {
              label: 'CHARX 저장',
              accessKey: 'X',
              onSelect: () => exportCardFromMenu(card.id, 'charx'),
            },
            {
              label: 'PNG 저장',
              accessKey: 'P',
              onSelect: () => exportCardFromMenu(card.id, 'png'),
            },
            {
              label: 'JSON 저장',
              accessKey: 'J',
              onSelect: () => exportCardFromMenu(card.id, 'json'),
            },
          ],
          pickedCount: selection.selected.size,
          removePicked: () => removeMany([...selection.selected]),
          group: () => group(picked ? [...selection.selected] : [card.id]),
          ungroup: card.folder ? () => void setRisuCardsFolder([card.id], undefined) : undefined,
          ...touchMove,
        }}
      />
    );
  };

  const addMenuItems = [
    { label: '새 카드 만들기', disabled: busy, onSelect: () => void createNewRisuCard() },
    { label: '카드 파일 열기…', disabled: busy, onSelect: () => void openRisuCardFromDialog() },
    ...(sheetMenuItems.length > 0 ? (['divider', ...sheetMenuItems] as const) : []),
  ];

  return (
    <aside
      className={`risu-card-list ${collapsed ? 'collapsed' : ''} ${stage === 'hidden' ? 'stage-hidden' : ''}`}
      aria-label="Risu 카드 목록"
      aria-hidden={hiddenAndClosed}
      inert={hiddenAndClosed ? true : undefined}
    >
      <div className="library-list-head">
        <button
          type="button"
          className="icon-button library-list-toggle"
          title={listTitle}
          aria-label={listTitle}
          onClick={cycleRisuList}
        >
          <Icon name="chevron-left" size={18} />
        </button>
        {!collapsed && (
          <>
            <div className="library-list-title">
              <b>Risu 카드</b>
              <small>{cards.length}개</small>
            </div>
            <Menu label="＋ 추가" items={addMenuItems} align="right" />
          </>
        )}
      </div>

      {!collapsed && (
        <div className="risu-list-toolbar">
          <div className="risu-list-search">
            <Icon name="search" size={12} />
            <input
              type="search"
              value={query}
              placeholder="카드 검색…"
              aria-label="Risu 카드 검색"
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
      )}

      <nav
        className={`risu-list-nav ${collapsed ? '' : 'selectable'}`}
        aria-label="저장된 Risu 카드"
        tabIndex={0}
        {...(collapsed ? {} : selection.containerProps)}
        onPointerDownCapture={touch}
        onKeyDown={onListKeyDown}
      >
        {rows.length === 0
          ? !collapsed && (
              <p className="hint pad-x risu-list-empty">
                {filtering ? (
                  <>
                    「{query.trim()}」 검색 결과가 없습니다.{' '}
                    <button type="button" className="link-button" onClick={() => setQuery('')}>
                      검색 지우기
                    </button>
                  </>
                ) : (
                  '저장된 카드가 없습니다.'
                )}
              </p>
            )
          : rows.map((row) => {
              if (row.kind === 'folder' && collapsed) {
                return (
                  <IconFolder
                    key={`folder:${row.name}`}
                    scope={FOLDER_SCOPE}
                    name={row.name}
                    count={row.items.length}
                    unit="Risu 카드"
                    folded={isFolded(row.name)}
                    itemClass="library-item-main"
                  >
                    {row.items.map(renderCard)}
                  </IconFolder>
                );
              }
              if (row.kind === 'folder') {
                return (
                  <ListFolder
                    key={`folder:${row.name}`}
                    scope={FOLDER_SCOPE}
                    name={row.name}
                    count={row.items.length}
                    dragType={DRAG_TYPE}
                    renaming={renamingFolder === row.name}
                    setRenaming={(on) => setRenamingFolder(on ? row.name : undefined)}
                    onRename={(nextName) => {
                      const trimmed = nextName.trim();
                      if (!trimmed || trimmed === row.name) return;
                      toggleFolder(folderKey(FOLDER_SCOPE, trimmed), isFolded(row.name));
                      updateLibrary((current) => {
                        const color = current.folderColors?.[folderKey(FOLDER_SCOPE, row.name)];
                        let next = setFolderColor(current, FOLDER_SCOPE, row.name, undefined);
                        if (color && !next.folderColors?.[folderKey(FOLDER_SCOPE, trimmed)]) {
                          next = setFolderColor(next, FOLDER_SCOPE, trimmed, color);
                        }
                        return next;
                      });
                      void renameRisuCardFolder(row.name, trimmed);
                    }}
                    onUngroup={() => {
                      const beforeLayout = useRisuStore
                        .getState()
                        .cards.map((item) => ({ id: item.id, folder: item.folder }));
                      const beforeColor =
                        useStore.getState().library?.folderColors?.[
                          folderKey(FOLDER_SCOPE, row.name)
                        ];
                      void ungroupRisuCardFolder(row.name);
                      updateLibrary((current) =>
                        setFolderColor(current, FOLDER_SCOPE, row.name, undefined),
                      );
                      toast(`「${row.name}」 폴더를 해제했습니다.`, 'info', {
                        label: '실행 취소',
                        onClick: () => {
                          void restoreRisuCardLayout(beforeLayout);
                          if (beforeColor) {
                            updateLibrary((current) =>
                              setFolderColor(current, FOLDER_SCOPE, row.name, beforeColor),
                            );
                          }
                        },
                      });
                    }}
                    onPickAll={() => selection.selectAll(row.items.map((item) => item.id))}
                    startDrag={() => {
                      const ids = row.items.map((item) => item.id);
                      setDragging(ids);
                      return { ids, grabbed: ids[0], folder: row.name };
                    }}
                    endDrag={() => setDragging([])}
                    onDrop={(payload) =>
                      payload.folder
                        ? void reorderRisuCards(payload.ids, payload.grabbed, row.items[0].id, true)
                        : void moveRisuCardsIntoFolder(payload.ids, row.name)
                    }
                  >
                    {row.items.map(renderCard)}
                  </ListFolder>
                );
              }
              return renderCard(row.item);
            })}

        {collapsed && (
          <button
            type="button"
            className="library-item-main add"
            title="새 카드"
            disabled={busy}
            onClick={() => void createNewRisuCard()}
          >
            <span className="avatar">
              <Icon name="plus" />
            </span>
          </button>
        )}
        {!collapsed && selection.boxElement}
      </nav>

      {!collapsed && selection.selected.size > 0 && (
        <div className="selection-bar">
          <span className="selection-count">
            {selection.selected.size}개<span className="bar-label"> 선택</span>
          </span>
          <button
            type="button"
            className="with-icon"
            title="새 폴더로 묶기 (Ctrl+G)"
            onClick={() => group([...selection.selected])}
          >
            <Icon name="folder" size={14} />
            <span className="bar-label">묶기</span>
          </button>
          <button
            type="button"
            className="with-icon danger-quiet"
            title="선택한 카드 제거"
            onClick={() => {
              removeMany([...selection.selected]);
              selection.clear();
            }}
          >
            <Icon name="trash" size={14} />
            <span className="bar-label">제거</span>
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
            <Icon name="close" size={14} />
            <span className="bar-label">선택 해제</span>
          </button>
        </div>
      )}

      {!collapsed && (
        <div className="risu-list-footer">
          <button
            type="button"
            className="link-button"
            disabled={busy}
            onClick={() => void openRisuCardFromDialog()}
          >
            카드 파일 열기
          </button>
        </div>
      )}
    </aside>
  );
}
