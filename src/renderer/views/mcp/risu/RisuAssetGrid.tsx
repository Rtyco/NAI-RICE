import { useEffect, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import type { RisuAssetInfo } from '../../../../core/risu/types';
import { ensureRisuThumb, useRisuStore } from '../../../risuStore';
import { assetMetaLabel, type AssetGridColumns } from './risuAssetHelpers';

export function RisuAssetThumbImage({
  asset,
  onNaturalAspect,
}: {
  asset: RisuAssetInfo;
  onNaturalAspect?: (ratio: number) => void;
}) {
  const thumb = useRisuStore((state) => state.thumbs[asset.id]);
  useEffect(() => {
    if (asset.isImage) void ensureRisuThumb(asset.id);
  }, [asset.id, asset.isImage]);

  if (!thumb) {
    return <span className="risu-tile-placeholder">{asset.ext.toUpperCase()}</span>;
  }
  return (
    <img
      src={thumb}
      alt={asset.name}
      loading="lazy"
      decoding="async"
      draggable={false}
      onLoad={(event) => {
        if (!onNaturalAspect) return;
        const { naturalWidth, naturalHeight } = event.currentTarget;
        if (naturalWidth > 0 && naturalHeight > 0) {
          onNaturalAspect(naturalWidth / naturalHeight);
        }
      }}
    />
  );
}

export function RisuAssetGrid({
  assets,
  activeId,
  portraitAssetId,
  columns,
  aspectRatio,
  isPicked,
  onClickItem,
  onSelect,
  onOpenSingle,
  onContextMenu,
  onFirstAspect,
  containerProps,
  boxElement,
}: {
  assets: RisuAssetInfo[];
  activeId?: string;
  portraitAssetId?: string;
  columns: AssetGridColumns;
  aspectRatio: string;
  isPicked: (id: string) => boolean;
  onClickItem: (event: MouseEvent, id: string) => boolean;
  onSelect: (id: string) => void;
  onOpenSingle: (id: string) => void;
  onContextMenu: (event: MouseEvent, asset: RisuAssetInfo) => void;
  onFirstAspect: (ratio: number) => void;
  containerProps: Record<string, unknown>;
  boxElement: ReactNode;
}) {
  return (
    <div
      className="result-grid risu-asset-result-grid selectable"
      role="listbox"
      aria-label="추가 에셋"
      aria-multiselectable
      style={
        {
          '--result-columns': columns,
          '--result-aspect': aspectRatio,
        } as CSSProperties
      }
      {...containerProps}
    >
      {assets.map((asset, index) => {
        const isSelected = asset.id === activeId;
        const picked = isPicked(asset.id);
        const isPortrait = asset.id === portraitAssetId;
        return (
          <button
            key={asset.id}
            type="button"
            role="option"
            data-select-id={asset.id}
            aria-selected={isSelected}
            className={`${isSelected ? 'selected' : ''} ${picked ? 'picked' : ''}`}
            title={`${asset.name} · ${assetMetaLabel(asset)}`}
            onClick={(event) => {
              if (onClickItem(event, asset.id)) return;
              onSelect(asset.id);
            }}
            onDoubleClick={() => onOpenSingle(asset.id)}
            onContextMenu={(event) => onContextMenu(event, asset)}
          >
            <RisuAssetThumbImage
              asset={asset}
              onNaturalAspect={index === 0 ? onFirstAspect : undefined}
            />
            {(asset.source === 'added' || asset.source === 'replaced') && (
              <span className="risu-tile-badges">
                {asset.source === 'added' && <span className="pill">추가</span>}
                {asset.source === 'replaced' && <span className="pill warn">교체</span>}
              </span>
            )}
            {isPortrait && (
              <span className="card-favorite" title="캐릭터 아이콘">
                ★
              </span>
            )}
            <span className="risu-tile-caption">{asset.name}</span>
          </button>
        );
      })}
      {boxElement}
    </div>
  );
}
