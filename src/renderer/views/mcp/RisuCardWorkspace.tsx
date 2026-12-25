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
import { RisuCardSwitcher } from './risu/RisuCardSwitcher';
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
        accessKey: 'O',
        onSelect: () => void selectRisuCard(card.id),
      },
      {
        label: '에이전트에 첨부',
        accessKey: 'A',
        onSelect: () =>
          void selectRisuCard(card.id).then((ok) => {
            if (ok) void attachOpenRisuCardToAgent();
          }),
      },
      'divider',
      {
        label: 'CHARX 저장',
        accessKey: 'X',
        onSelect: () =>
          void selectRisuCard(card.id).then((ok) => {
            if (ok) void exportRisuCard('charx');
          }),
      },
      {
        label: 'PNG 저장',
        accessKey: 'P',
        onSelect: () =>
          void selectRisuCard(card.id).then((ok) => {
            if (ok) void exportRisuCard('png');
          }),
      },
      {
        label: 'JSON 저장',
        accessKey: 'J',
        onSelect: () =>
          void selectRisuCard(card.id).then((ok) => {
            if (ok) void exportRisuCard('json');
          }),
      },
      'divider',
      {
        label: '목록에서 제거',
        accessKey: 'D',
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

  const imageAssetCount = summary ? summary.assets.filter((item) => item.isImage).length : 0;
  const libraryCharacters = library?.characters ?? [];

  return (
    <div
      className={`risu-workspace ${dragOver ? 'drag-over' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {!summary ? (
        <div className={`risu-empty-state ${dragOver ? 'drag-over' : ''}`}>
          <div className="risu-empty-card">
            <Icon name="card" size={28} />
            <h3>Risu 카드</h3>
            <p className="hint">
              <code>.charx</code> · <code>.png</code> · <code>.json</code>
            </p>
            {cards.length > 0 && (
              <RisuCardSwitcher
                cards={cards}
                busy={busy}
                sheetMenuItems={sheetMenuItems}
                libraryCharacters={libraryCharacters}
                onDeleteCard={(card) => void confirmDeleteCard(card)}
                onOpenCardMenu={openCardMenu}
                variant="empty"
              />
            )}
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
          <aside className="risu-side-rail" aria-label="Risu 카드 탐색">
            <RisuCardSwitcher
              cards={cards}
              activeCardId={summary.sessionId}
              busy={busy}
              sheetMenuItems={sheetMenuItems}
              libraryCharacters={libraryCharacters}
              onDeleteCard={(card) => void confirmDeleteCard(card)}
              onOpenCardMenu={openCardMenu}
              variant="rail"
            />

            <div className="risu-side-scroll">
              <div className="risu-portrait-box">
                {portraitThumb ? (
                  <img src={portraitThumb} alt={summary.fields.name} />
                ) : (
                  <div className="risu-portrait-empty">
                    <Icon name="portrait" size={24} />
                    <small>초상화 없음</small>
                  </div>
                )}
              </div>

              <div className="risu-card-meta">
                <span>{summary.format.toUpperCase()}</span>
                <span>로어 {summary.loreEntries.length}</span>
                <span>에셋 {imageAssetCount}</span>
              </div>

              <div className="risu-portrait-actions">
                <button type="button" onClick={() => void replaceRisuPortrait()}>
                  초상화 교체
                </button>
                {summary.portraitAssetId && (
                  <button
                    type="button"
                    className="link-button"
                    title="캐릭터 레퍼런스로 추가"
                    onClick={() =>
                      void sendRisuAssetToAid(summary.portraitAssetId!, 'characterReferences')
                    }
                  >
                    레퍼런스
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
            </div>
          </aside>

          <section className="risu-main-pane">
            {subTab === 'basic' && <RisuBasicEditor summary={summary} />}
            {subTab === 'lorebook' && <RisuLorebookEditor summary={summary} />}
            {subTab === 'assets' && <RisuAssetsEditor summary={summary} />}
          </section>
        </div>
      )}
    </div>
  );
}
