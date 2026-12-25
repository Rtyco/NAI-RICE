import { useEffect, useMemo, useState } from 'react';
import { buildRisuCbsSnippet } from '../../../../core/risu/RisuCardDocument';
import type { RisuAssetInfo, RisuCardSummary } from '../../../../core/risu/types';
import { openDialog } from '../../../components/dialogStack';
import { Icon } from '../../../components/Icon';
import { formatBytes } from '../../../lib/bytes';
import {
  addRisuAssetsFromDialog,
  deleteRisuAssets,
  ensureRisuThumb,
  renameRisuAsset,
  saveRisuLorebook,
  sendRisuAssetToAid,
  sendRisuAssetToInpaint,
  setRisuAssetAsPortrait,
  useRisuStore,
} from '../../../risuStore';
import { toast } from '../../../store';
import { RisuPackScenesDialog } from '../RisuPackScenesDialog';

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

export function RisuAssetsEditor({ summary }: { summary: RisuCardSummary }) {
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
          aria-label="에셋 검색"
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

      {filtered.length === 0 ? (
        <p className="hint pad">
          {query.trim() ? (
            <>
              「{query.trim()}」 검색 결과가 없습니다.{' '}
              <button type="button" className="link-button" onClick={() => setQuery('')}>
                검색 지우기
              </button>
            </>
          ) : (
            '이미지 에셋이 없습니다.'
          )}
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
