import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { buildRisuCbsSnippet } from '../../../core/risu/RisuCardDocument';
import type {
  RisuAssetInfo,
  RisuCardListItem,
  RisuCardSummary,
  RisuEditableFields,
  RisuEditableLoreEntry,
} from '../../../core/risu/types';
import { showContextMenu } from '../../components/contextMenuStore';
import { confirmDialog, openDialog } from '../../components/dialogStack';
import { Icon } from '../../components/Icon';
import { Menu } from '../../components/ui';
import {
  addRisuAssetsFromDialog,
  attachOpenRisuCardToAgent,
  createNewRisuCard,
  createRisuCardFromCharacter,
  createRisuCardFromFolder,
  deleteRisuAssets,
  deleteRisuCard,
  ensureRisuThumb,
  exportRisuCard,
  openRisuCardFromDialog,
  openRisuCardFromFile,
  renameRisuAsset,
  replaceRisuPortrait,
  saveRisuFields,
  saveRisuLorebook,
  selectRisuCard,
  sendRisuAssetToAid,
  sendRisuAssetToInpaint,
  setRisuAssetAsPortrait,
  useRisuStore,
} from '../../risuStore';
import { toast, useStore } from '../../store';
import { RisuPackScenesDialog } from './RisuPackScenesDialog';

type RisuSubTab = 'basic' | 'lorebook' | 'assets';

function formatBytes(bytes: number): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function AssetCard({ asset, isPortrait }: { asset: RisuAssetInfo; isPortrait: boolean }) {
  const thumb = useRisuStore((state) => state.thumbs[asset.id]);
  const [editingName, setEditingName] = useState(asset.name);

  useEffect(() => {
    setEditingName(asset.name);
  }, [asset.name]);

  useEffect(() => {
    if (asset.isImage) void ensureRisuThumb(asset.id);
  }, [asset.id, asset.isImage]);

  const commitName = () => {
    const trimmed = editingName.trim();
    if (!trimmed) {
      setEditingName(asset.name);
      return;
    }
    if (trimmed !== asset.name) void renameRisuAsset(asset.id, trimmed);
  };

  return (
    <article className={`risu-asset-card ${isPortrait ? 'portrait' : ''}`}>
      <div className="risu-asset-preview">
        {asset.isImage && thumb ? (
          <img src={thumb} alt={asset.name} loading="lazy" draggable={false} />
        ) : (
          <div className="risu-asset-placeholder">{asset.ext.toUpperCase()}</div>
        )}
        <span className="risu-asset-badges">
          {isPortrait && <span className="pill safe">대표</span>}
          {asset.source === 'added' && <span className="pill">추가</span>}
          {asset.source === 'replaced' && <span className="pill warn">교체</span>}
        </span>
      </div>
      <div className="risu-asset-meta">
        <input
          type="text"
          value={editingName}
          aria-label="에셋 이름"
          onChange={(event) => setEditingName(event.target.value)}
          onBlur={commitName}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
        />
        <small>
          {asset.ext.toUpperCase()}
          {asset.byteSize > 0 ? ` · ${formatBytes(asset.byteSize)}` : ''}
        </small>
      </div>
      {asset.isImage && (
        <div className="risu-asset-actions">
          <button
            type="button"
            className="link-button"
            title="캐릭터 레퍼런스로 추가"
            onClick={() => void sendRisuAssetToAid(asset.id, 'characterReferences')}
          >
            레퍼런스
          </button>
          <button
            type="button"
            className="link-button"
            title="인페인트로 열기"
            onClick={() => void sendRisuAssetToInpaint(asset.id)}
          >
            인페인트
          </button>
          <button
            type="button"
            className="link-button"
            title="바이브로 추가"
            onClick={() => void sendRisuAssetToAid(asset.id, 'vibes')}
          >
            바이브
          </button>
          {!isPortrait && (
            <button
              type="button"
              className="link-button"
              title="대표 초상화로 지정"
              onClick={() => void setRisuAssetAsPortrait(asset.id)}
            >
              초상화
            </button>
          )}
          <button
            type="button"
            className="link-button danger"
            title="에셋 삭제"
            onClick={() => void deleteRisuAssets([asset.id])}
          >
            삭제
          </button>
        </div>
      )}
    </article>
  );
}

function BasicFieldsEditor({ summary }: { summary: RisuCardSummary }) {
  const [fields, setFields] = useState<RisuEditableFields>(summary.fields);
  const [tagsText, setTagsText] = useState(() => summary.fields.tags.join(', '));
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setFields(summary.fields);
    setTagsText(summary.fields.tags.join(', '));
  }, [summary.sessionId, summary.fields]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const commit = (next: RisuEditableFields) => {
    setFields(next);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void saveRisuFields(next), 220);
  };

  const patch = (partial: Partial<RisuEditableFields>) => commit({ ...fields, ...partial });

  return (
    <div className="risu-basic-editor">
      <div className="three-column-fields">
        <label className="field">
          <span>이름</span>
          <input
            type="text"
            value={fields.name}
            onChange={(event) => patch({ name: event.target.value })}
          />
        </label>
        <label className="field">
          <span>제작자</span>
          <input
            type="text"
            value={fields.creator}
            onChange={(event) => patch({ creator: event.target.value })}
          />
        </label>
        <label className="field">
          <span>버전</span>
          <input
            type="text"
            value={fields.characterVersion}
            placeholder="1.0"
            onChange={(event) => patch({ characterVersion: event.target.value })}
          />
        </label>
      </div>

      <label className="field">
        <span>태그</span>
        <input
          type="text"
          value={tagsText}
          placeholder="fantasy, catgirl"
          onChange={(event) => {
            const raw = event.target.value;
            setTagsText(raw);
            patch({
              tags: raw
                .split(',')
                .map((tag) => tag.trim())
                .filter(Boolean),
            });
          }}
        />
      </label>

      <label className="field">
        <span>설명 · 외형</span>
        <textarea
          rows={7}
          value={fields.description}
          onChange={(event) => patch({ description: event.target.value })}
        />
      </label>

      <div className="two-column-fields">
        <label className="field">
          <span>성격</span>
          <textarea
            rows={4}
            value={fields.personality}
            onChange={(event) => patch({ personality: event.target.value })}
          />
        </label>
        <label className="field">
          <span>배경 · 시나리오</span>
          <textarea
            rows={4}
            value={fields.scenario}
            onChange={(event) => patch({ scenario: event.target.value })}
          />
        </label>
      </div>

      <label className="field">
        <span>첫 대사</span>
        <textarea
          rows={4}
          value={fields.firstMessage}
          onChange={(event) => patch({ firstMessage: event.target.value })}
        />
      </label>

      <div className="risu-alt-greetings">
        <div className="risu-section-head">
          <b>대체 첫 대사 ({fields.alternateGreetings.length})</b>
          <button
            type="button"
            className="link-button with-icon"
            onClick={() => patch({ alternateGreetings: [...fields.alternateGreetings, ''] })}
          >
            <Icon name="plus" size={12} /> 추가
          </button>
        </div>
        {fields.alternateGreetings.map((text, idx) => (
          <div key={idx} className="risu-alt-row">
            <textarea
              rows={2}
              value={text}
              placeholder={`대체 첫 대사 #${idx + 1}`}
              onChange={(event) => {
                const next = [...fields.alternateGreetings];
                next[idx] = event.target.value;
                patch({ alternateGreetings: next });
              }}
            />
            <button
              type="button"
              className="icon-button danger-quiet"
              title="삭제"
              aria-label="삭제"
              onClick={() =>
                patch({
                  alternateGreetings: fields.alternateGreetings.filter((_, i) => i !== idx),
                })
              }
            >
              <Icon name="trash" size={13} />
            </button>
          </div>
        ))}
      </div>

      <div className="two-column-fields">
        <label className="field">
          <span>시스템 프롬프트</span>
          <textarea
            rows={4}
            value={fields.systemPrompt}
            onChange={(event) => patch({ systemPrompt: event.target.value })}
          />
        </label>
        <label className="field">
          <span>대화 후 지침</span>
          <textarea
            rows={4}
            value={fields.postHistoryInstructions}
            onChange={(event) => patch({ postHistoryInstructions: event.target.value })}
          />
        </label>
      </div>

      <label className="field">
        <span>제작자 메모</span>
        <textarea
          rows={3}
          value={fields.creatorNotes}
          onChange={(event) => patch({ creatorNotes: event.target.value })}
        />
      </label>
    </div>
  );
}

function LorebookEditor({ summary }: { summary: RisuCardSummary }) {
  const [bookName, setBookName] = useState(summary.lorebookName);
  const [entries, setEntries] = useState<RisuEditableLoreEntry[]>(summary.loreEntries);
  const [query, setQuery] = useState('');
  const [selectedUid, setSelectedUid] = useState<string | undefined>(summary.loreEntries[0]?.uid);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setBookName(summary.lorebookName);
    setEntries(summary.loreEntries);
    setSelectedUid((prev) =>
      summary.loreEntries.some((item) => item.uid === prev) ? prev : summary.loreEntries[0]?.uid,
    );
  }, [summary.sessionId, summary.lorebookName, summary.loreEntries]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const commit = (nextName: string, nextEntries: RisuEditableLoreEntry[]) => {
    setBookName(nextName);
    setEntries(nextEntries);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void saveRisuLorebook(nextName, nextEntries), 220);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) =>
      `${entry.name} ${entry.keys.join(' ')} ${entry.content}`.toLowerCase().includes(q),
    );
  }, [entries, query]);

  const active = entries.find((item) => item.uid === selectedUid) ?? filtered[0];

  const addEntry = () => {
    const uid = `new:${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const next: RisuEditableLoreEntry = {
      uid,
      name: `로어 항목 ${entries.length + 1}`,
      keys: [],
      content: '',
      enabled: true,
      constant: false,
      insertionOrder: (entries.length + 1) * 10,
    };
    const nextList = [...entries, next];
    setSelectedUid(uid);
    commit(bookName, nextList);
  };

  const patchEntry = (uid: string, partial: Partial<RisuEditableLoreEntry>) => {
    commit(
      bookName,
      entries.map((item) => (item.uid === uid ? { ...item, ...partial } : item)),
    );
  };

  const removeEntry = (uid: string) => {
    const nextList = entries.filter((item) => item.uid !== uid);
    if (selectedUid === uid) setSelectedUid(nextList[0]?.uid);
    commit(bookName, nextList);
  };

  return (
    <div className="risu-lore-split">
      <div className="risu-lore-list-pane">
        <div className="risu-lore-toolbar">
          <input
            type="search"
            value={query}
            placeholder="로어 검색…"
            onChange={(event) => setQuery(event.target.value)}
          />
          <button type="button" className="accent with-icon" onClick={addEntry}>
            <Icon name="plus" size={12} /> 추가
          </button>
        </div>

        <div className="risu-lore-items">
          {filtered.length === 0 ? (
            <p className="hint pad">로어북 항목이 없습니다.</p>
          ) : (
            filtered.map((entry) => (
              <div
                key={entry.uid}
                className={`risu-lore-item ${active?.uid === entry.uid ? 'active' : ''} ${entry.enabled ? '' : 'disabled'}`}
                onClick={() => setSelectedUid(entry.uid)}
              >
                <input
                  type="checkbox"
                  checked={entry.enabled}
                  title="활성화"
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => patchEntry(entry.uid, { enabled: event.target.checked })}
                />
                <div className="risu-lore-item-text">
                  <b>{entry.name || '(이름 없음)'}</b>
                  <small>
                    {entry.constant ? '항상 활성' : entry.keys.join(', ') || '키워드 없음'}
                  </small>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="risu-lore-detail-pane">
        <label className="field">
          <span>로어북 이름</span>
          <input
            type="text"
            value={bookName}
            onChange={(event) => commit(event.target.value, entries)}
          />
        </label>

        {active ? (
          <>
            <div className="risu-section-head">
              <b>항목 편집</b>
              <button
                type="button"
                className="link-button danger with-icon"
                onClick={() => removeEntry(active.uid)}
              >
                <Icon name="trash" size={12} /> 삭제
              </button>
            </div>
            <div className="two-column-fields">
              <label className="field">
                <span>항목 이름</span>
                <input
                  type="text"
                  value={active.name}
                  onChange={(event) => patchEntry(active.uid, { name: event.target.value })}
                />
              </label>
              <label className="field">
                <span>삽입 순서</span>
                <input
                  type="number"
                  value={active.insertionOrder}
                  onChange={(event) =>
                    patchEntry(active.uid, { insertionOrder: Number(event.target.value) || 0 })
                  }
                />
              </label>
            </div>
            <label className="field">
              <span>키워드</span>
              <input
                type="text"
                value={active.keys.join(', ')}
                disabled={active.constant}
                placeholder="의상, 드레스, dress"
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
                <span>항상 활성화</span>
              </label>
            </div>
            <label className="field risu-lore-content">
              <span>내용</span>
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

function AssetsEditor({ summary }: { summary: RisuCardSummary }) {
  const [query, setQuery] = useState('');
  const imageAssets = useMemo(
    () => summary.assets.filter((item) => item.isImage),
    [summary.assets],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return imageAssets;
    return imageAssets.filter((item) => `${item.name} ${item.ext}`.toLowerCase().includes(q));
  }, [imageAssets, query]);

  const copyCbs = () => {
    const snippet = buildRisuCbsSnippet(summary.assets);
    if (!snippet) {
      toast('복사할 이미지 에셋이 없습니다.');
      return;
    }
    void navigator.clipboard.writeText(snippet).then(() => {
      toast('CBS 에셋 목록을 복사했습니다.');
    });
  };

  const addCbsLoreEntry = () => {
    const snippet = buildRisuCbsSnippet(summary.assets);
    if (!snippet) {
      toast('로어북에 기록할 이미지 에셋이 없습니다.');
      return;
    }
    const existing = summary.loreEntries.find((e) => e.name === '에셋 목록 (NAI RICE)');
    const nextEntries = existing
      ? summary.loreEntries.map((e) => (e.uid === existing.uid ? { ...e, content: snippet } : e))
      : [
          ...summary.loreEntries,
          {
            uid: `new:${Date.now()}`,
            name: '에셋 목록 (NAI RICE)',
            keys: [],
            content: snippet,
            enabled: true,
            constant: true,
            insertionOrder: 100,
          },
        ];
    void saveRisuLorebook(summary.lorebookName, nextEntries).then(() => {
      toast('로어북에 「에셋 목록 (NAI RICE)」 항목을 반영했습니다.');
    });
  };

  return (
    <div className="risu-assets-view">
      <div className="risu-assets-toolbar">
        <button
          type="button"
          className="accent with-icon"
          onClick={() =>
            void openDialog((close) => (
              <RisuPackScenesDialog hasPortrait={Boolean(summary.portraitAssetId)} close={close} />
            ))
          }
        >
          <Icon name="images" size={14} /> 씬 이미지 담기
        </button>
        <button type="button" className="with-icon" onClick={() => void addRisuAssetsFromDialog()}>
          <Icon name="plus" size={13} /> 파일 추가
        </button>
        <button type="button" className="with-icon" onClick={copyCbs}>
          <Icon name="copy" size={13} /> CBS 복사
        </button>
        <button type="button" className="link-button" onClick={addCbsLoreEntry}>
          로어북에 추가
        </button>
        <div className="header-spacer" />
        <input
          type="search"
          className="risu-asset-search"
          value={query}
          placeholder="에셋 검색…"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      {filtered.length === 0 ? (
        <p className="hint pad">
          {imageAssets.length === 0 ? '이미지 에셋이 없습니다.' : '검색 결과가 없습니다.'}
        </p>
      ) : (
        <div className="risu-asset-grid">
          {filtered.map((asset) => (
            <AssetCard
              key={asset.id}
              asset={asset}
              isPortrait={asset.id === summary.portraitAssetId}
            />
          ))}
        </div>
      )}
    </div>
  );
}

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
              {subTab === 'basic' && <BasicFieldsEditor summary={summary} />}
              {subTab === 'lorebook' && <LorebookEditor summary={summary} />}
              {subTab === 'assets' && <AssetsEditor summary={summary} />}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
