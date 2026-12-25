import { useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { Library } from '../../../../core/domain/types';
import type { RisuCardListItem } from '../../../../core/risu/types';
import { Icon } from '../../../components/Icon';
import { Menu } from '../../../components/ui';
import { rangeBetween } from '../../../components/useBoxSelection';
import { cycleRisuList, risuListStageOf, setPeek, stageTitle, useLayout } from '../../../layout';
import { usePanelCompact } from '../../../panelWidths';
import { projectAvatarUrl } from '../../../projectOps';
import {
  createNewRisuCard,
  openRisuCardFromDialog,
  selectRisuCard,
  useRisuStore,
} from '../../../risuStore';
import { useShortcut } from '../../../useShortcut';

export function RisuCardListPanel({
  cards,
  activeCardId,
  busy,
  library,
  sheetMenuItems,
  onDeleteCards,
  onOpenCardMenu,
}: {
  cards: RisuCardListItem[];
  activeCardId?: string;
  busy: boolean;
  library: Library | null;
  sheetMenuItems: Array<{ label: string; onSelect: () => void } | 'divider'>;
  onDeleteCards: (targets: RisuCardListItem[]) => void;
  onOpenCardMenu: (
    event: MouseEvent,
    card: RisuCardListItem,
    pickedCards: RisuCardListItem[],
  ) => void;
}) {
  const stage = useLayout(risuListStageOf);
  const peek = useLayout((state) => state.peek);
  const peekPart = useLayout((state) => state.peekPart);
  const hiddenAndClosed =
    stage === 'hidden' && !(peek === 'left' && (!peekPart || peekPart === 'leftPanel'));
  const collapsed = usePanelCompact('risu-list');
  const cardAvatars = useRisuStore((state) => state.cardAvatars);
  const [query, setQuery] = useState('');
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const anchorRef = useRef<string | undefined>(undefined);
  const listTitle = stageTitle('Risu 카드 목록', 'risuListStage', stage, 'F7');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return cards;
    return cards.filter((card) => {
      const charName = card.source?.characterId
        ? (library?.characters.find((c) => c.id === card.source!.characterId)?.name ?? '')
        : '';
      return `${card.name} ${card.sourceName} ${card.source?.folder ?? ''} ${charName}`
        .toLowerCase()
        .includes(q);
    });
  }, [cards, query, library]);

  const visibleIds = useMemo(() => filtered.map((card) => card.id), [filtered]);
  const validPicked = useMemo(
    () => pickedIds.filter((id) => cards.some((card) => card.id === id)),
    [pickedIds, cards],
  );
  const pickedSet = useMemo(() => new Set(validPicked), [validPicked]);
  const pickedCards = useMemo(
    () => cards.filter((card) => pickedSet.has(card.id)),
    [cards, pickedSet],
  );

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

  useShortcut('Alt+ArrowUp', () => step(-1));
  useShortcut('Alt+ArrowDown', () => step(1));
  useShortcut('Ctrl+Shift+N', () => void createNewRisuCard());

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

  const handleRowClick = (event: MouseEvent, card: RisuCardListItem) => {
    if (!collapsed && event.shiftKey) {
      event.preventDefault();
      const range = rangeBetween(visibleIds, anchorRef.current ?? activeCardId, card.id) ?? [
        card.id,
      ];
      anchorRef.current = card.id;
      setPickedIds((prev) => [...new Set([...prev, ...range])]);
      return;
    }
    if (!collapsed && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      anchorRef.current = card.id;
      setPickedIds((prev) =>
        prev.includes(card.id) ? prev.filter((id) => id !== card.id) : [...prev, card.id],
      );
      return;
    }
    anchorRef.current = card.id;
    if (validPicked.length) setPickedIds([]);
    selectAndCloseOverlay(card.id);
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!visibleIds.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      step(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      step(-1);
    } else if (event.key === ' ' && activeCardId && !collapsed) {
      event.preventDefault();
      anchorRef.current = activeCardId;
      setPickedIds((prev) =>
        prev.includes(activeCardId)
          ? prev.filter((id) => id !== activeCardId)
          : [...prev, activeCardId],
      );
    } else if (event.key === 'a' && (event.ctrlKey || event.metaKey) && !collapsed) {
      event.preventDefault();
      setPickedIds(visibleIds);
    } else if (event.key === 'Escape' && validPicked.length) {
      event.preventDefault();
      setPickedIds([]);
    } else if (event.key === 'Delete') {
      const targets = pickedCards.length
        ? pickedCards
        : cards.filter((card) => card.id === activeCardId);
      if (targets.length) {
        event.preventDefault();
        onDeleteCards(targets);
      }
    }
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
        className="risu-list-nav"
        role="listbox"
        aria-label="저장된 Risu 카드"
        tabIndex={0}
        onKeyDown={onListKeyDown}
      >
        {filtered.length === 0
          ? !collapsed && (
              <p className="hint pad-x risu-list-empty">
                {query.trim() ? (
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
          : filtered.map((card) => {
              const active = card.id === activeCardId;
              const picked = !collapsed && pickedSet.has(card.id);
              const thumb = avatarOf(card);
              const sourceCharName = card.source?.characterId
                ? library?.characters.find((c) => c.id === card.source!.characterId)?.name
                : undefined;
              const sourceBadge = card.source?.folder || sourceCharName;
              const subtitle = `${card.format.toUpperCase()} · 로어 ${card.loreCount} · 에셋 ${card.imageAssetCount}${sourceBadge ? ` · ${sourceBadge}` : ''}`;

              return (
                <div
                  key={card.id}
                  role="option"
                  aria-selected={active}
                  className={`library-item risu-list-item ${active ? 'selected' : ''} ${picked ? 'picked' : ''}`}
                  onContextMenu={(event) =>
                    onOpenCardMenu(event, card, picked ? pickedCards : [card])
                  }
                >
                  <button
                    type="button"
                    className="library-item-main"
                    title={collapsed ? `${card.name} · ${subtitle}` : undefined}
                    onClick={(event) => handleRowClick(event, card)}
                  >
                    <span className="avatar">
                      {thumb ? (
                        <img src={thumb} alt="" draggable={false} />
                      ) : (
                        card.name.slice(0, 1) || '?'
                      )}
                    </span>
                    {!collapsed && (
                      <span className="project-meta">
                        <b className="risu-list-name">
                          <span>{card.name}</span>
                          {card.dirty && (
                            <span className="risu-dirty-dot" title="내보내지 않은 수정 있음" />
                          )}
                        </b>
                        <small>{subtitle}</small>
                      </span>
                    )}
                  </button>
                  {!collapsed && (
                    <button
                      type="button"
                      className="icon-button item-actions"
                      title="메뉴"
                      aria-label={`${card.name} 메뉴`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenCardMenu(event, card, picked ? pickedCards : [card]);
                      }}
                    >
                      ⋯
                    </button>
                  )}
                </div>
              );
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
      </nav>

      {!collapsed && validPicked.length > 0 && (
        <div className="selection-bar">
          <span className="selection-count">
            {validPicked.length}개<span className="bar-label"> 선택</span>
          </span>
          <button
            type="button"
            className="with-icon danger-quiet"
            title="선택한 카드 제거"
            onClick={() => {
              onDeleteCards(pickedCards);
              setPickedIds([]);
            }}
          >
            <Icon name="trash" size={14} />
            <span className="bar-label">제거</span>
          </button>
          <button
            type="button"
            className="link-button"
            title="선택 반전"
            onClick={() => setPickedIds(visibleIds.filter((id) => !pickedSet.has(id)))}
          >
            반전
          </button>
          <button
            type="button"
            className="link-button with-icon"
            title="선택 해제 (Esc)"
            onClick={() => setPickedIds([])}
          >
            <Icon name="close" size={14} />
            <span className="bar-label">해제</span>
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
