import { useEffect, useMemo, useState, type DragEvent } from 'react';
import type { RisuCardListItem } from '../../../core/risu/types';
import { confirmDialog } from '../../components/dialogStack';
import { Icon } from '../../components/Icon';
import { PanelResizer } from '../../components/PanelResizer';
import { Menu } from '../../components/ui';
import { cycleRisuList, risuListStageOf, stageTitle, useLayout } from '../../layout';
import {
  createNewRisuCard,
  createRisuCardFromCharacter,
  createRisuCardFromFolder,
  deleteRisuCard,
  deleteRisuCards,
  ensureRisuThumb,
  openRisuCardFromDialog,
  openRisuCardFromFile,
  useRisuStore,
} from '../../risuStore';
import { useStore } from '../../store';
import { RisuAdvancedEditor } from './risu/RisuAdvancedEditor';
import { RisuAssetsEditor } from './risu/RisuAssetsEditor';
import { RisuBasicEditor } from './risu/RisuBasicEditor';
import { RisuCardListPanel } from './risu/RisuCardListPanel';
import { RisuLorebookEditor } from './risu/RisuLorebookEditor';

type RisuSubTab = 'basic' | 'advanced' | 'lorebook' | 'assets';

export function RisuCardWorkspace() {
  const summary = useRisuStore((state) => state.summary);
  const cards = useRisuStore((state) => state.cards);
  const busy = useRisuStore((state) => state.busy);
  const library = useStore((state) => state.library);
  const listStage = useLayout(risuListStageOf);
  const isPhone = useLayout((state) => state.widthClass === 'phone');
  const [subTab, setSubTab] = useState<RisuSubTab>('basic');
  const [dragOver, setDragOver] = useState(false);

  const listTitle = stageTitle('Risu 카드 목록', 'risuListStage', listStage, 'F7');
  const reopenList = !isPhone && listStage === 'hidden' && (
    <button
      type="button"
      className="icon-button risu-reopen-list"
      title={listTitle}
      aria-label={listTitle}
      data-panel-toggle
      onClick={cycleRisuList}
    >
      <Icon name="card" size={16} />
    </button>
  );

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

  const confirmDeleteCards = async (targets: RisuCardListItem[]) => {
    if (!targets.length) return;
    const message =
      targets.length === 1 ? (
        <p>
          「{targets[0].name}」 카드를 목록에서 제거하시겠습니까? 내보내지 않은 수정 사항은 복구할
          수 없습니다.
        </p>
      ) : (
        <p>
          선택한 Risu 카드 {targets.length}개를 목록에서 제거하시겠습니까? 내보내지 않은 수정 사항은
          복구할 수 없습니다.
        </p>
      );
    const ok = await confirmDialog({
      title: 'Risu 카드 제거',
      message,
      confirmLabel: '제거',
      danger: true,
    });
    if (!ok) return;
    if (targets.length === 1) void deleteRisuCard(targets[0].id);
    else void deleteRisuCards(targets.map((item) => item.id));
  };

  useEffect(() => {
    if (summary?.portraitAssetId) void ensureRisuThumb(summary.portraitAssetId);
  }, [summary?.portraitAssetId]);

  useEffect(() => {
    if (!dragOver) return;
    const clear = () => setDragOver(false);
    window.addEventListener('drop', clear, true);
    window.addEventListener('dragend', clear);
    window.addEventListener('blur', clear);
    window.addEventListener('pointermove', clear);
    return () => {
      window.removeEventListener('drop', clear, true);
      window.removeEventListener('dragend', clear);
      window.removeEventListener('blur', clear);
      window.removeEventListener('pointermove', clear);
    };
  }, [dragOver]);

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
  const advancedFilledCount = summary
    ? [
        summary.fields.systemPrompt,
        summary.fields.postHistoryInstructions,
        summary.fields.additionalText,
        summary.fields.exampleMessage,
        summary.fields.depthPromptText,
        summary.fields.backgroundHTML,
        summary.fields.defaultVariables,
        summary.fields.customModuleToggle,
      ].filter((value) => Boolean(value.trim())).length
    : 0;

  return (
    <div
      className={`risu-workspace ${dragOver ? 'drag-over' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className={`risu-body list-${listStage}`}>
        <RisuCardListPanel
          cards={cards}
          activeCardId={summary?.sessionId}
          busy={busy}
          library={library}
          sheetMenuItems={sheetMenuItems}
          ownsBulkShortcuts={subTab === 'basic' || subTab === 'advanced'}
          onDeleteCards={(targets) => void confirmDeleteCards(targets)}
        />
        {listStage === 'open' && <PanelResizer panel="risu-list" />}

        <section className="risu-editor-pane">
          {!summary ? (
            <div className={`risu-empty-state ${dragOver ? 'drag-over' : ''}`}>
              {reopenList && <div className="risu-empty-top">{reopenList}</div>}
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
            <>
              <div className="mcp-subtabs risu-subtabs" role="tablist" aria-label="Risu 카드 구역">
                {reopenList}
                <button
                  type="button"
                  role="tab"
                  aria-selected={subTab === 'basic'}
                  className={`mcp-subtab ${subTab === 'basic' ? 'active' : ''}`}
                  onClick={() => setSubTab('basic')}
                >
                  <span>기본 정보</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={subTab === 'advanced'}
                  className={`mcp-subtab ${subTab === 'advanced' ? 'active' : ''}`}
                  onClick={() => setSubTab('advanced')}
                >
                  <span>고급 설정</span>
                  {advancedFilledCount > 0 && (
                    <span className="mcp-tab-count">{advancedFilledCount}</span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={subTab === 'lorebook'}
                  className={`mcp-subtab ${subTab === 'lorebook' ? 'active' : ''}`}
                  onClick={() => setSubTab('lorebook')}
                >
                  <span>로어북</span>
                  <span className="mcp-tab-count">{summary.loreEntries.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={subTab === 'assets'}
                  className={`mcp-subtab ${subTab === 'assets' ? 'active' : ''}`}
                  onClick={() => setSubTab('assets')}
                >
                  <span>추가 에셋</span>
                  <span className="mcp-tab-count">{imageAssetCount}</span>
                </button>
              </div>

              <div className={`risu-main-pane ${subTab === 'assets' ? 'assets-stage' : ''}`}>
                {subTab === 'basic' && <RisuBasicEditor summary={summary} />}
                {subTab === 'advanced' && <RisuAdvancedEditor summary={summary} />}
                {subTab === 'lorebook' && <RisuLorebookEditor summary={summary} />}
                {subTab === 'assets' && (
                  <RisuAssetsEditor key={summary.sessionId} summary={summary} />
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
