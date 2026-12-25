import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { buildRisuCbsSnippet } from '../../../core/risu/RisuCardDocument';
import type {
  RisuAssetInfo,
  RisuCardSummary,
  RisuEditableFields,
  RisuEditableLoreEntry,
} from '../../../core/risu/types';
import { confirmDialog, openDialog } from '../../components/dialogStack';
import { Icon } from '../../components/Icon';
import {
  addRisuAssetsFromDialog,
  attachOpenRisuCardToAgent,
  closeRisuCard,
  createNewRisuCard,
  deleteRisuAssets,
  ensureRisuThumb,
  exportRisuCard,
  openRisuCardFromDialog,
  openRisuCardFromFile,
  renameRisuAsset,
  replaceRisuPortrait,
  saveRisuFields,
  saveRisuLorebook,
  sendRisuAssetToAid,
  sendRisuAssetToInpaint,
  setRisuAssetAsPortrait,
  useRisuStore,
} from '../../risuStore';
import { toast } from '../../store';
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
          {asset.source === 'added' && <span className="pill">새로 추가</span>}
          {asset.source === 'replaced' && <span className="pill warn">교체됨</span>}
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
            title="캐릭터 레퍼런스로 가져오기"
            onClick={() => void sendRisuAssetToAid(asset.id, 'characterReferences')}
          >
            레퍼런스
          </button>
          <button
            type="button"
            className="link-button"
            title="인페인트 참고 이미지로 열기"
            onClick={() => void sendRisuAssetToInpaint(asset.id)}
          >
            인페인트
          </button>
          <button
            type="button"
            className="link-button"
            title="바이브로 가져오기"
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
          <span>캐릭터 이름</span>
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
        <span>태그 (쉼표 구분)</span>
        <input
          type="text"
          value={tagsText}
          placeholder="예: fantasy, catgirl, korean"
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
        <span>캐릭터 설명 · 외형 (Description)</span>
        <textarea
          rows={7}
          value={fields.description}
          onChange={(event) => patch({ description: event.target.value })}
        />
      </label>

      <div className="two-column-fields">
        <label className="field">
          <span>성격 (Personality)</span>
          <textarea
            rows={4}
            value={fields.personality}
            onChange={(event) => patch({ personality: event.target.value })}
          />
        </label>
        <label className="field">
          <span>배경 · 시나리오 (Scenario)</span>
          <textarea
            rows={4}
            value={fields.scenario}
            onChange={(event) => patch({ scenario: event.target.value })}
          />
        </label>
      </div>

      <label className="field">
        <span>첫 대사 (First Message)</span>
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
          <span>시스템 프롬프트 (System Prompt)</span>
          <textarea
            rows={4}
            value={fields.systemPrompt}
            onChange={(event) => patch({ systemPrompt: event.target.value })}
          />
        </label>
        <label className="field">
          <span>대화 후 지침 (Post-History Instructions)</span>
          <textarea
            rows={4}
            value={fields.postHistoryInstructions}
            onChange={(event) => patch({ postHistoryInstructions: event.target.value })}
          />
        </label>
      </div>

      <label className="field">
        <span>제작자 메모 (Creator Notes)</span>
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
      name: `새 로어 항목 ${entries.length + 1}`,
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
                    {entry.constant ? '상시 활성' : entry.keys.join(', ') || '키워드 없음'}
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
              <b>선택한 항목 편집</b>
              <button
                type="button"
                className="link-button danger with-icon"
                onClick={() => removeEntry(active.uid)}
              >
                <Icon name="trash" size={12} /> 항목 삭제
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
                <span>삽입 순서 (Insertion Order)</span>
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
              <span>활성화 키워드 (쉼표 구분)</span>
              <input
                type="text"
                value={active.keys.join(', ')}
                disabled={active.constant}
                placeholder="예: 의상, 드레스, dress"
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
                <span>항상 활성화 (Constant)</span>
              </label>
            </div>
            <label className="field risu-lore-content">
              <span>내용 (Content)</span>
              <textarea
                rows={12}
                value={active.content}
                onChange={(event) => patchEntry(active.uid, { content: event.target.value })}
              />
            </label>
          </>
        ) : (
          <p className="hint">왼쪽에서 항목을 선택하거나 새 항목을 추가하십시오.</p>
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
      toast('RisuAI 에셋 목록 · CBS({{img::...}}) 구문을 복사했습니다.');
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
          <Icon name="images" size={14} /> 작업 씬 이미지 일괄 담기
        </button>
        <button type="button" className="with-icon" onClick={() => void addRisuAssetsFromDialog()}>
          <Icon name="plus" size={13} /> 이미지 파일 추가
        </button>
        <button type="button" className="with-icon" onClick={copyCbs}>
          <Icon name="copy" size={13} /> CBS 목록 복사
        </button>
        <button type="button" className="link-button" onClick={addCbsLoreEntry}>
          로어북에 목록 추가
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
          {imageAssets.length === 0
            ? '등록된 이미지 에셋이 없습니다. 「작업 씬 이미지 일괄 담기」로 NAI RICE에서 생성한 씬 이미지를 바로 넣을 수 있습니다.'
            : '검색 결과가 없습니다.'}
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
  const busy = useRisuStore((state) => state.busy);
  const portraitThumb = useRisuStore((state) =>
    state.summary?.portraitAssetId ? state.thumbs[state.summary.portraitAssetId] : undefined,
  );
  const [subTab, setSubTab] = useState<RisuSubTab>('basic');
  const [dragOver, setDragOver] = useState(false);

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

  const onCloseCard = async () => {
    if (summary?.dirty) {
      const ok = await confirmDialog({
        title: 'Risu 카드 닫기',
        message: <p>내보내지 않은 수정 사항이 있습니다. 저장하지 않고 닫으시겠습니까?</p>,
        confirmLabel: '닫기',
        danger: true,
      });
      if (!ok) return;
    }
    void closeRisuCard();
  };

  if (!summary) {
    return (
      <div
        className={`risu-empty-state ${dragOver ? 'drag-over' : ''}`}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <div className="risu-empty-card">
          <Icon name="card" size={30} />
          <h3>Risu 캐릭터 카드 워크스페이스</h3>
          <p>
            <code>.charx</code> · <code>.png</code> · <code>.json</code> 카드를 열어 RisuAI처럼
            캐릭터 정보와 로어북을 편집하고, NAI RICE에서 생성한 씬 이미지를 에셋으로 일괄 패킹해
            무손실로 다시 저장할 수 있습니다.
          </p>
          <div className="risu-empty-actions">
            <button
              type="button"
              className="accent with-icon"
              disabled={busy}
              onClick={() => void openRisuCardFromDialog()}
            >
              <Icon name="folder" size={14} /> Risu 카드 열기
            </button>
            <button
              type="button"
              className="with-icon"
              disabled={busy}
              onClick={() => void createNewRisuCard()}
            >
              <Icon name="plus" size={14} /> 새 빈 카드 만들기
            </button>
          </div>
          <small className="hint">
            카드를 이 영역에 끌어다 놓아도 바로 열립니다. 원본의 Risu 정규식·트리거·모듈·기타 파일은
            수정 시 손실 없이 그대로 보존됩니다.
          </small>
        </div>
      </div>
    );
  }

  const extras = summary.preservedExtras;
  const preservedParts = [
    extras.customScriptCount > 0 ? `정규식 ${extras.customScriptCount}` : '',
    extras.triggerCount > 0 ? `트리거 ${extras.triggerCount}` : '',
    extras.nonImageAssetCount > 0 ? `비이미지 에셋 ${extras.nonImageAssetCount}` : '',
    extras.otherZipFileCount > 0 ? `기타 파일 ${extras.otherZipFileCount}` : '',
  ].filter(Boolean);

  const imageAssetCount = summary.assets.filter((item) => item.isImage).length;

  return (
    <div
      className={`risu-workspace ${dragOver ? 'drag-over' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="risu-topbar">
        <div className="risu-topbar-title">
          <b>{summary.fields.name || summary.sourceName}</b>
          <span className="pill">{summary.format.toUpperCase()}</span>
          {summary.dirty && <span className="pill warn">수정됨</span>}
          {(extras.hasRisuExtensions || preservedParts.length > 0) && (
            <span
              className="pill safe"
              title="원본 카드의 RisuAI 전용 확장 설정과 미인식 파일은 내보내기 시 손실 없이 그대로 유지됩니다."
            >
              확장 보존 ✓{preservedParts.length ? ` (${preservedParts.join(' · ')})` : ''}
            </span>
          )}
        </div>
        <div className="risu-topbar-actions">
          <button
            type="button"
            className="with-icon"
            title="이 카드를 오른쪽 AI 에이전트에 첨부"
            onClick={() => void attachOpenRisuCardToAgent()}
          >
            <Icon name="agent" size={13} /> 에이전트에 첨부
          </button>
          <button type="button" disabled={busy} onClick={() => void openRisuCardFromDialog()}>
            다른 카드 열기
          </button>
          <button
            type="button"
            className="accent with-icon"
            disabled={busy}
            onClick={() => void exportRisuCard('charx')}
          >
            <Icon name="export" size={13} /> CHARX 저장
          </button>
          <button type="button" disabled={busy} onClick={() => void exportRisuCard('png')}>
            PNG
          </button>
          <button type="button" disabled={busy} onClick={() => void exportRisuCard('json')}>
            JSON
          </button>
          <button
            type="button"
            className="icon-button"
            title="카드 닫기"
            onClick={() => void onCloseCard()}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>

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
                레퍼런스로 등록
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
              에셋 · 씬 패킹 <small>{imageAssetCount}</small>
            </button>
          </nav>

          <p className="hint risu-rail-hint">
            오른쪽 AI 에이전트에서 <code>get_open_risu_card</code> ·{' '}
            <code>update_open_risu_card</code>로 이 카드를 직접 읽고 수정 제안할 수 있습니다.
          </p>
        </aside>

        <section className="risu-main-pane">
          {subTab === 'basic' && <BasicFieldsEditor summary={summary} />}
          {subTab === 'lorebook' && <LorebookEditor summary={summary} />}
          {subTab === 'assets' && <AssetsEditor summary={summary} />}
        </section>
      </div>
    </div>
  );
}
