import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { buildRisuCbsSnippet } from '../../../../core/risu/RisuCardDocument';
import type { RisuAssetInfo, RisuCardSummary } from '../../../../core/risu/types';
import { showContextMenu } from '../../../components/contextMenuStore';
import { openDialog } from '../../../components/dialogStack';
import { Icon } from '../../../components/Icon';
import { useBoxSelection } from '../../../components/useBoxSelection';
import { formatBytes } from '../../../lib/bytes';
import {
  addRisuAssetsFromDialog,
  deleteRisuAssets,
  ensureRisuThumb,
  renameRisuAsset,
  saveRisuLorebook,
  sendRisuAssetsToAid,
  sendRisuAssetToAid,
  sendRisuAssetToInpaint,
  setRisuAssetAsPortrait,
  useRisuStore,
} from '../../../risuStore';
import { toast } from '../../../store';
import { useShortcut } from '../../../useShortcut';
import { RisuPackScenesDialog } from '../RisuPackScenesDialog';

function AssetCard({
  asset,
  isPortrait,
  picked,
  onPick,
  onContextMenu,
  registerInput,
}: {
  asset: RisuAssetInfo;
  isPortrait: boolean;
  picked: boolean;
  onPick: (event: MouseEvent) => boolean;
  onContextMenu: (event: MouseEvent) => void;
  registerInput: (el: HTMLInputElement | null) => void;
}) {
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
    <article
      data-select-id={asset.id}
      className={`risu-asset-card ${isPortrait ? 'portrait' : ''} ${picked ? 'picked' : ''}`}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('input, button')) return;
        onPick(event);
      }}
      onContextMenu={onContextMenu}
    >
      <div className="risu-asset-preview">
        {asset.isImage && thumb ? (
          <img src={thumb} alt={asset.name} loading="lazy" draggable={false} />
        ) : (
          <div className="risu-asset-placeholder">{asset.ext.toUpperCase()}</div>
        )}
        <span className="risu-asset-badges">
          {isPortrait && <span className="pill safe">아이콘</span>}
          {asset.source === 'added' && <span className="pill">추가</span>}
          {asset.source === 'replaced' && <span className="pill warn">교체</span>}
        </span>
      </div>
      <div className="risu-asset-meta">
        <input
          ref={registerInput}
          type="text"
          value={editingName}
          aria-label="에셋 이름"
          onChange={(event) => setEditingName(event.target.value)}
          onBlur={commitName}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') {
              setEditingName(asset.name);
              event.currentTarget.blur();
            }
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
              title="캐릭터 아이콘으로 지정"
              onClick={() => void setRisuAssetAsPortrait(asset.id)}
            >
              아이콘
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
  const nameInputs = useRef(new Map<string, HTMLInputElement>());
  const imageAssets = useMemo(
    () => summary.assets.filter((item) => item.isImage),
    [summary.assets],
  );
  const filtering = Boolean(query.trim());
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return imageAssets;
    return imageAssets.filter((item) => `${item.name} ${item.ext}`.toLowerCase().includes(q));
  }, [imageAssets, query]);

  const visibleIds = useMemo(() => filtered.map((item) => item.id), [filtered]);
  const deleteMany = (ids: string[]) => {
    if (ids.length) void deleteRisuAssets(ids);
  };
  const selection = useBoxSelection<HTMLDivElement>(visibleIds, deleteMany, {
    selectAllKey: () => visibleIds,
    allowOnItems: true,
  });

  useShortcut(
    'Ctrl+Shift+I',
    () => selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id))),
    visibleIds.length > 0,
  );

  const focusRenameInput = (assetId: string) => {
    const el = nameInputs.current.get(assetId);
    if (!el) return;
    el.focus();
    el.select();
  };

  const onCardContextMenu = (event: MouseEvent, asset: RisuAssetInfo) => {
    const picked = selection.isSelected(asset.id);
    const targetIds = picked && selection.selected.size > 1 ? [...selection.selected] : [asset.id];
    const multi = targetIds.length > 1;
    const isPortrait = asset.id === summary.portraitAssetId;

    showContextMenu(event, [
      ...(multi
        ? [
            {
              label: `선택한 ${targetIds.length}개를 레퍼런스로 추가`,
              accessKey: 'R',
              onSelect: () => void sendRisuAssetsToAid(targetIds, 'characterReferences'),
            },
            {
              label: `선택한 ${targetIds.length}개를 바이브로 추가`,
              accessKey: 'V',
              onSelect: () => void sendRisuAssetsToAid(targetIds, 'vibes'),
            },
          ]
        : [
            ...(!isPortrait
              ? [
                  {
                    label: '캐릭터 아이콘으로 지정',
                    accessKey: 'P',
                    onSelect: () => void setRisuAssetAsPortrait(asset.id),
                  },
                ]
              : []),
            {
              label: '캐릭터 레퍼런스로 추가',
              accessKey: 'R',
              onSelect: () => void sendRisuAssetToAid(asset.id, 'characterReferences'),
            },
            {
              label: '인페인트로 열기',
              accessKey: 'E',
              onSelect: () => void sendRisuAssetToInpaint(asset.id),
            },
            {
              label: '바이브로 추가',
              accessKey: 'V',
              onSelect: () => void sendRisuAssetToAid(asset.id, 'vibes'),
            },
            {
              label: '이름 바꾸기',
              accessKey: 'M',
              onSelect: () => focusRenameInput(asset.id),
            },
          ]),
      'divider',
      {
        label: filtering ? '표시된 에셋 모두 선택' : '모두 선택',
        accessKey: 'A',
        hint: 'Ctrl+A',
        disabled: visibleIds.length === 0,
        onSelect: () => selection.selectAll(visibleIds),
      },
      {
        label: '선택 반전',
        accessKey: 'I',
        hint: 'Ctrl+Shift+I',
        disabled: visibleIds.length === 0,
        onSelect: () => selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id))),
      },
      'divider',
      {
        label: multi ? `선택한 ${targetIds.length}개 삭제` : '삭제',
        accessKey: 'D',
        danger: true,
        onSelect: () => {
          deleteMany(targetIds);
          if (multi) selection.clear();
        },
      },
    ]);
  };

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
            secondaryKeys: [],
            content: snippet,
            enabled: true,
            constant: true,
            selective: false,
            useRegex: false,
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
        <small className="risu-assets-count">
          {filtering
            ? `표시 ${filtered.length}/${imageAssets.length}`
            : `추가 에셋 ${imageAssets.length}개`}
        </small>
        <div className="header-spacer" />
        <input
          type="search"
          className="risu-asset-search"
          value={query}
          placeholder="추가 에셋 검색…"
          aria-label="추가 에셋 검색"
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

      {selection.selected.size > 0 && (
        <div className="selection-bar wide risu-assets-selection">
          <span className="selection-count">
            {selection.selected.size}개<span className="bar-label"> 선택</span>
          </span>
          <button
            type="button"
            className="with-icon"
            title="선택한 에셋을 캐릭터 레퍼런스로 추가"
            onClick={() => void sendRisuAssetsToAid([...selection.selected], 'characterReferences')}
          >
            <Icon name="portrait" size={14} />
            <span className="bar-label">레퍼런스</span>
          </button>
          <button
            type="button"
            className="with-icon"
            title="선택한 에셋을 바이브로 추가"
            onClick={() => void sendRisuAssetsToAid([...selection.selected], 'vibes')}
          >
            <Icon name="vibe" size={14} />
            <span className="bar-label">바이브</span>
          </button>
          <button
            type="button"
            className="with-icon danger-quiet"
            title="선택한 에셋 삭제"
            onClick={() => {
              deleteMany([...selection.selected]);
              selection.clear();
            }}
          >
            <Icon name="trash" size={14} />
            <span className="bar-label">삭제</span>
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

      {filtered.length === 0 ? (
        <p className="hint pad">
          {filtering ? (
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
        <div className="risu-asset-grid selectable" {...selection.containerProps}>
          {filtered.map((asset) => (
            <AssetCard
              key={asset.id}
              asset={asset}
              isPortrait={asset.id === summary.portraitAssetId}
              picked={selection.isSelected(asset.id)}
              onPick={(event) => selection.clickItem(event, asset.id)}
              onContextMenu={(event) => onCardContextMenu(event, asset)}
              registerInput={(el) => {
                if (el) nameInputs.current.set(asset.id, el);
                else nameInputs.current.delete(asset.id);
              }}
            />
          ))}
          {selection.boxElement}
        </div>
      )}
    </div>
  );
}
