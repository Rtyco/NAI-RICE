import { useEffect, useMemo, useState, type DragEvent, type MouseEvent } from 'react';
import type { RisuCardListItem } from '../../../core/risu/types';
import { showContextMenu } from '../../components/contextMenuStore';
import { confirmDialog } from '../../components/dialogStack';
import { Icon } from '../../components/Icon';
import { Menu } from '../../components/ui';
import {
  attachOpenRisuCardToAgent,
  createNewRisuCard,
  createRisuCardFromCharacter,
  createRisuCardFromFolder,
  deleteRisuCard,
  ensureRisuThumb,
  exportRisuCard,
  openRisuCardFromDialog,
  openRisuCardFromFile,
  replaceRisuPortrait,
  selectRisuCard,
  sendRisuAssetToAid,
  useRisuStore,
} from '../../risuStore';
import { useStore } from '../../store';
import { RisuAssetsEditor } from './risu/RisuAssetsEditor';
import { RisuBasicEditor } from './risu/RisuBasicEditor';
import { RisuLorebookEditor } from './risu/RisuLorebookEditor';

type RisuSubTab = 'basic' | 'lorebook' | 'assets';

export function RisuCardWorkspace() {
  const summary = useRisuStore((state) => state.summary);
  const cards = useRisuStore((state) => state.cards);
  const busy = useRisuStore((state) => state.busy);
  const library = useStore((state) => state.library);
  const portraitThumb = useRisuStore((state) =>
    state.summary?.portraitAssetId ? state.thumbs[state.summary.portraitAssetId] : undefined,
  );
  const [subTab, setSubTab] = useState<RisuSubTab>('basic');
  const [dragOver, setDragOver] = useState(false);
  const [cardQuery, setCardQuery] = useState('');

  const sheetMenuItems = useMemo(() => {
    if (!library) return [];
    const items: Array<{ label: string; onSelect: () => void } | 'divider'> = [];
    const folderEntries = Object.entries(library.folderBriefs ?? {});
    for (const [folderName, brief] of folderEntries) {
      const charIds = new Set(
        library.projects
          .filter((proj) => proj.folder === folderName)
          .flatMap((proj) => proj.characters.map((slot) => slot.characterId)),
      );
      const members = library.characters.filter(
        (char) => char.folder === folderName || charIds.has(char.id),
      );
      items.push({
        label: `시리즈 · ${folderName}`,
        onSelect: () => void createRisuCardFromFolder(folderName, brief, members),
      });
    }
    const charsWithProfile = library.characters.filter((c) => Boolean(c.profile));
    const charCandidates = charsWithProfile.length
      ? charsWithProfile
      : library.characters.slice(0, 12);
    if (folderEntries.length > 0 && charCandidates.length > 0) items.push('divider');
    for (const char of charCandidates.slice(0, 20)) {
      const folderBrief = char.folder ? library.folderBriefs?.[char.folder] : undefined;
      items.push({
        label: `캐릭터 · ${char.name}`,
        onSelect: () => void createRisuCardFromCharacter(char, folderBrief),
      });
    }
    return items;
  }, [library]);

  const filteredCards = useMemo(() => {
    const q = cardQuery.trim().toLowerCase();
    if (!q) return cards;
    return cards.filter((card) =>
      `${card.name} ${card.sourceName} ${card.source?.folder ?? ''}`.toLowerCase().includes(q),
    );
  }, [cards, cardQuery]);

  const confirmDeleteCard = async (card: RisuCardListItem) => {
    const ok = await confirmDialog({
      title: 'Risu 카드 제거',
      message: (
        <p>
          「{card.name}」 카드를 목록에서 제거하시겠습니까? 내보내지 않은 수정 사항은 복구할 수
          없습니다.
        </p>
      ),
      confirmLabel: '제거',
      danger: true,
    });
    if (ok) void deleteRisuCard(card.id);
  };

  const openCardMenu = (event: MouseEvent, card: RisuCardListItem) => {
    showContextMenu(event, [
      {
        label: '열기',
        onSelect: () => void selectRisuCard(card.id),
      },
      {
        label: '에이전트에 첨부',
        onSelect: () =>
          void selectRisuCard(card.id).then((ok) => {
            if (ok) void attachOpenRisuCardToAgent();
          }),
      },
      'divider',
      {
        label: 'CHARX 저장',
        onSelect: () =>
          void selectRisuCard(card.id).then((ok) => {
            if (ok) void exportRisuCard('charx');
          }),
      },
      {
        label: 'PNG 저장',
        onSelect: () =>
          void selectRisuCard(card.id).then((ok) => {
            if (ok) void exportRisuCard('png');
          }),
      },
      {
        label: 'JSON 저장',
        onSelect: () =>
          void selectRisuCard(card.id).then((ok) => {
            if (ok) void exportRisuCard('json');
          }),
      },
      'divider',
      {
        label: '목록에서 제거',
        danger: true,
        onSelect: () => void confirmDeleteCard(card),
      },
    ]);
  };

  useEffect(() => {
    if (summary?.portraitAssetId) void ensureRisuThumb(summary.portraitAssetId);
  }, [summary?.portraitAssetId]);

  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    setDragOver(true);
  };

  const onDragLeave = (event: DragEvent<HTMLElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragOver(false);
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    const file = event.dataTransfer.files[0];
    if (file) void openRisuCardFromFile(file);
  };

  const catalogRail = (
    <aside className="risu-catalog-rail" aria-label="Risu 카드 목록">
      <div className="risu-catalog-head">
        <b>카드 목록</b>
        <span className="pill">{cards.length}</span>
        <div className="header-spacer" />
        <button
          type="button"
          className="icon-button"
          title="새 카드"
          aria-label="새 카드"
          disabled={busy}
          onClick={() => void createNewRisuCard()}
        >
          <Icon name="plus" size={13} />
        </button>
        <button
          type="button"
          className="icon-button"
          title="카드 열기"
          aria-label="카드 열기"
          disabled={busy}
          onClick={() => void openRisuCardFromDialog()}
        >
          <Icon name="folder" size={13} />
        </button>
      </div>

      <div className="risu-catalog-tools">
        <input
          type="search"
          value={cardQuery}
          placeholder="카드 검색…"
          aria-label="Risu 카드 검색"
          onChange={(event) => setCardQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && cardQuery) {
              event.preventDefault();
              event.stopPropagation();
              setCardQuery('');
            }
          }}
        />
        {sheetMenuItems.length > 0 && <Menu label="시트 ▾" items={sheetMenuItems} align="right" />}
      </div>

      <div
        className="risu-catalog-list"
        role="listbox"
        aria-label="생성·열린 Risu 카드"
        tabIndex={0}
        onKeyDown={(event) => {
          if (!filteredCards.length) return;
          const currentIdx = filteredCards.findIndex((c) => c.id === summary?.sessionId);
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            const next = filteredCards[(currentIdx + 1) % filteredCards.length];
            void selectRisuCard(next.id);
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            const next =
              filteredCards[(currentIdx - 1 + filteredCards.length) % filteredCards.length];
            void selectRisuCard(next.id);
          }
        }}
      >
        {filteredCards.length === 0 ? (
          <p className="hint risu-catalog-empty">
            {cards.length === 0 ? '생성된 Risu 카드가 없습니다.' : '검색 결과가 없습니다.'}
          </p>
        ) : (
          filteredCards.map((card) => {
            const active = card.id === summary?.sessionId;
            const sourceCharName = card.source?.characterId
              ? library?.characters.find((c) => c.id === card.source!.characterId)?.name
              : undefined;
            const sourceBadge = card.source?.folder || sourceCharName;
            return (
              <div
                key={card.id}
                role="option"
                aria-selected={active}
                className={`risu-catalog-item ${active ? 'active' : ''}`}
                onClick={() => !active && void selectRisuCard(card.id)}
                onContextMenu={(event) => openCardMenu(event, card)}
              >
                <div className="risu-catalog-item-top">
                  <Icon name="card" size={13} />
                  <b>{card.name}</b>
                  {card.dirty && (
                    <span className="risu-dirty-dot" title="내보내지 않은 수정 있음" />
                  )}
                  <button
                    type="button"
                    className="icon-button danger risu-catalog-del"
                    title="목록에서 제거"
                    aria-label={`${card.name} 제거`}
                    onClick={(event) => {
                      event.stopPropagation();
                      void confirmDeleteCard(card);
                    }}
                  >
                    <Icon name="close" size={11} />
                  </button>
                </div>
                <div className="risu-catalog-item-meta">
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
    </aside>
  );

  const imageAssetCount = summary ? summary.assets.filter((item) => item.isImage).length : 0;

  return (
    <div
      className={`risu-workspace ${dragOver ? 'drag-over' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className={`risu-shell ${summary ? 'has-card' : 'empty-card'}`}>
        {catalogRail}

        {!summary ? (
          <div className={`risu-empty-state ${dragOver ? 'drag-over' : ''}`}>
            <div className="risu-empty-card">
              <Icon name="card" size={28} />
              <h3>Risu 카드</h3>
              <p className="hint">
                <code>.charx</code> · <code>.png</code> · <code>.json</code>
              </p>
              <div className="risu-empty-actions">
                <button
                  type="button"
                  className="accent with-icon"
                  disabled={busy}
                  onClick={() => void openRisuCardFromDialog()}
                >
                  <Icon name="folder" size={14} /> 카드 열기
                </button>
                <button
                  type="button"
                  className="with-icon"
                  disabled={busy}
                  onClick={() => void createNewRisuCard()}
                >
                  <Icon name="plus" size={14} /> 새 카드
                </button>
                {sheetMenuItems.length > 0 && (
                  <Menu label="시트에서 만들기 ▾" items={sheetMenuItems} align="left" />
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="risu-body">
            <aside className="risu-side-rail">
              <div className="risu-portrait-box">
                {portraitThumb ? (
                  <img src={portraitThumb} alt={summary.fields.name} />
                ) : (
                  <div className="risu-portrait-empty">
                    <Icon name="portrait" size={28} />
                    <small>초상화 없음</small>
                  </div>
                )}
              </div>
              <div className="risu-portrait-actions">
                <button type="button" onClick={() => void replaceRisuPortrait()}>
                  초상화 교체
                </button>
                {summary.portraitAssetId && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      void sendRisuAssetToAid(summary.portraitAssetId!, 'characterReferences')
                    }
                  >
                    레퍼런스로 추가
                  </button>
                )}
              </div>

              <nav className="risu-subnav" aria-label="Risu 카드 구역">
                <button
                  type="button"
                  className={subTab === 'basic' ? 'active' : ''}
                  onClick={() => setSubTab('basic')}
                >
                  기본 정보
                </button>
                <button
                  type="button"
                  className={subTab === 'lorebook' ? 'active' : ''}
                  onClick={() => setSubTab('lorebook')}
                >
                  로어북 <small>{summary.loreEntries.length}</small>
                </button>
                <button
                  type="button"
                  className={subTab === 'assets' ? 'active' : ''}
                  onClick={() => setSubTab('assets')}
                >
                  에셋 <small>{imageAssetCount}</small>
                </button>
              </nav>
            </aside>

            <section className="risu-main-pane">
              {subTab === 'basic' && <RisuBasicEditor summary={summary} />}
              {subTab === 'lorebook' && <RisuLorebookEditor summary={summary} />}
              {subTab === 'assets' && <RisuAssetsEditor summary={summary} />}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
