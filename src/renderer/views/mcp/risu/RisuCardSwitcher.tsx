import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { RisuCardListItem } from '../../../../core/risu/types';
import { Icon } from '../../../components/Icon';
import { Menu } from '../../../components/ui';
import { createNewRisuCard, openRisuCardFromDialog, selectRisuCard } from '../../../risuStore';

export function RisuCardSwitcher({
  cards,
  activeCardId,
  busy,
  sheetMenuItems,
  libraryCharacters,
  onDeleteCard,
  onOpenCardMenu,
  variant = 'rail',
}: {
  cards: RisuCardListItem[];
  activeCardId?: string;
  busy: boolean;
  sheetMenuItems: Array<{ label: string; onSelect: () => void } | 'divider'>;
  libraryCharacters: Array<{ id: string; name: string }>;
  onDeleteCard: (card: RisuCardListItem) => void;
  onOpenCardMenu: (event: MouseEvent, card: RisuCardListItem) => void;
  variant?: 'rail' | 'empty';
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const activeCard = useMemo(
    () => cards.find((card) => card.id === activeCardId),
    [cards, activeCardId],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return cards;
    return cards.filter((card) =>
      `${card.name} ${card.sourceName} ${card.source?.folder ?? ''}`.toLowerCase().includes(q),
    );
  }, [cards, query]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [open]);

  const toggleOpen = () => {
    if (open) {
      setOpen(false);
      setQuery('');
      return;
    }
    setQuery('');
    const currentIdx = cards.findIndex((card) => card.id === activeCardId);
    setActiveIndex(currentIdx >= 0 ? currentIdx : 0);
    setOpen(true);
  };

  const pickCard = (cardId: string) => {
    setOpen(false);
    setQuery('');
    if (cardId !== activeCardId) void selectRisuCard(cardId);
  };

  const clampedIdx = filtered.length ? Math.min(activeIndex, filtered.length - 1) : 0;

  return (
    <div ref={rootRef} className={`risu-switcher variant-${variant}`}>
      <button
        type="button"
        className={`risu-switcher-trigger ${open ? 'open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={
          activeCard
            ? `${activeCard.name} · 카드 전환 (${cards.length})`
            : `저장된 카드 (${cards.length})`
        }
        onClick={toggleOpen}
      >
        <Icon name="card" size={14} />
        <span className="risu-switcher-name">
          {activeCard ? activeCard.name : '저장된 카드 선택'}
        </span>
        {activeCard?.dirty && <span className="risu-dirty-dot" title="내보내지 않은 수정 있음" />}
        <span className="pill">{cards.length}</span>
        <Icon name="chevron" size={12} className="risu-switcher-caret" />
      </button>

      {open && (
        <div
          className="risu-switcher-popover"
          role="dialog"
          aria-label="저장된 Risu 카드 목록"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              if (query) {
                setQuery('');
                setActiveIndex(0);
              } else {
                setOpen(false);
              }
            } else if (event.key === 'ArrowDown' && filtered.length) {
              event.preventDefault();
              setActiveIndex((idx) => (idx + 1) % filtered.length);
            } else if (event.key === 'ArrowUp' && filtered.length) {
              event.preventDefault();
              setActiveIndex((idx) => (idx - 1 + filtered.length) % filtered.length);
            } else if (event.key === 'Enter' && filtered[clampedIdx]) {
              event.preventDefault();
              pickCard(filtered[clampedIdx].id);
            }
          }}
        >
          <div className="risu-switcher-actions">
            <button
              type="button"
              className="with-icon"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                void createNewRisuCard();
              }}
            >
              <Icon name="plus" size={12} /> 새 카드
            </button>
            <button
              type="button"
              className="with-icon"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                void openRisuCardFromDialog();
              }}
            >
              <Icon name="folder" size={12} /> 열기
            </button>
            <div className="header-spacer" />
            {sheetMenuItems.length > 0 && (
              <Menu
                label="시트 ▾"
                items={sheetMenuItems.map((item) =>
                  item === 'divider'
                    ? item
                    : {
                        ...item,
                        onSelect: () => {
                          setOpen(false);
                          item.onSelect();
                        },
                      },
                )}
                align="right"
              />
            )}
          </div>

          {cards.length > 0 && (
            <div className="risu-switcher-search">
              <Icon name="search" size={12} />
              <input
                ref={searchRef}
                type="search"
                value={query}
                placeholder="카드 검색…"
                aria-label="저장된 Risu 카드 검색"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
              />
            </div>
          )}

          <div className="risu-switcher-list" role="listbox" aria-label="저장된 Risu 카드">
            {filtered.length === 0 ? (
              <p className="hint risu-switcher-empty">
                {query.trim() ? (
                  <>
                    「{query.trim()}」 검색 결과가 없습니다.{' '}
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => {
                        setQuery('');
                        setActiveIndex(0);
                      }}
                    >
                      검색 지우기
                    </button>
                  </>
                ) : (
                  '생성된 Risu 카드가 없습니다.'
                )}
              </p>
            ) : (
              filtered.map((card, idx) => {
                const selected = card.id === activeCardId;
                const highlighted = idx === clampedIdx;
                const sourceCharName = card.source?.characterId
                  ? libraryCharacters.find((c) => c.id === card.source!.characterId)?.name
                  : undefined;
                const sourceBadge = card.source?.folder || sourceCharName;
                return (
                  <div
                    key={card.id}
                    role="option"
                    aria-selected={selected}
                    className={`risu-switcher-item ${selected ? 'selected' : ''} ${highlighted ? 'highlighted' : ''}`}
                    onMouseMove={() => idx !== clampedIdx && setActiveIndex(idx)}
                    onClick={() => pickCard(card.id)}
                    onContextMenu={(event) => onOpenCardMenu(event, card)}
                  >
                    <div className="risu-switcher-item-top">
                      <Icon name="card" size={12} />
                      <b>{card.name}</b>
                      {card.dirty && (
                        <span className="risu-dirty-dot" title="내보내지 않은 수정 있음" />
                      )}
                      <button
                        type="button"
                        className="icon-button danger risu-switcher-del"
                        title="목록에서 제거"
                        aria-label={`${card.name} 제거`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onDeleteCard(card);
                        }}
                      >
                        <Icon name="trash" size={11} />
                      </button>
                    </div>
                    <div className="risu-switcher-item-meta">
                      <span>
                        {card.format.toUpperCase()} · 로어 {card.loreCount} · 에셋{' '}
                        {card.imageAssetCount}
                      </span>
                      {sourceBadge && <span className="pill">{sourceBadge}</span>}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
