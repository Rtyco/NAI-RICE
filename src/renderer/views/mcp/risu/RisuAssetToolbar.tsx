import { Icon } from '../../../components/Icon';
import { Menu } from '../../../components/ui';
import type { AssetGridColumns, AssetViewMode } from './risuAssetHelpers';

export function RisuAssetToolbar({
  query,
  onQueryChange,
  hasFiltered,
  effectiveMode,
  canCompare,
  effectiveColumns,
  columnChoices,
  onSetColumns,
  onToggleCompare,
  onToggleGrid,
  onOpenPackScenes,
  onAddAssets,
  onCopyCbs,
  onAddCbsLore,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  hasFiltered: boolean;
  effectiveMode: AssetViewMode;
  canCompare: boolean;
  effectiveColumns: AssetGridColumns;
  columnChoices: readonly AssetGridColumns[];
  onSetColumns: (next: AssetGridColumns) => void;
  onToggleCompare: () => void;
  onToggleGrid: () => void;
  onOpenPackScenes: () => void;
  onAddAssets: () => void;
  onCopyCbs: () => void;
  onAddCbsLore: () => void;
}) {
  return (
    <div className="result-grid-bar risu-assets-topbar">
      <div className="risu-assets-left-tools">
        <button type="button" className="accent with-icon" onClick={onOpenPackScenes}>
          <Icon name="images" size={14} /> 씬 이미지 담기
        </button>
        <button type="button" className="with-icon" onClick={onAddAssets}>
          <Icon name="plus" size={13} /> 파일 추가
        </button>
        <Menu
          label="CBS ▾"
          align="left"
          items={[
            { label: 'CBS 에셋 목록 복사', onSelect: onCopyCbs },
            { label: '로어북에 「에셋 목록」 반영', onSelect: onAddCbsLore },
          ]}
        />
        <label className="scene-search risu-asset-search">
          <Icon name="search" size={13} />
          <input
            type="search"
            value={query}
            placeholder="에셋 검색…"
            aria-label="추가 에셋 검색"
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                event.stopPropagation();
                onQueryChange('');
              }
            }}
          />
        </label>
      </div>

      <div className="header-spacer" />

      {hasFiltered && (
        <div className="result-grid-controls">
          {effectiveMode === 'grid' && (
            <span className="segmented" role="group" aria-label="한 줄에 보일 이미지 수">
              {columnChoices.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className={choice === effectiveColumns ? 'active' : ''}
                  aria-pressed={choice === effectiveColumns}
                  title={`한 줄에 ${choice}장`}
                  onClick={() => onSetColumns(choice)}
                >
                  {choice}
                </button>
              ))}
            </span>
          )}
          {canCompare && (
            <button
              type="button"
              className={`icon-button ${effectiveMode === 'compare' ? 'active' : ''}`}
              title="비교 보기 (C)"
              aria-label="비교 보기"
              aria-pressed={effectiveMode === 'compare'}
              onClick={onToggleCompare}
            >
              <Icon name="compare" size={16} />
            </button>
          )}
          <button
            type="button"
            className={`icon-button ${effectiveMode === 'grid' ? 'active' : ''}`}
            title={effectiveMode === 'grid' ? '한 장씩 보기 (G)' : '모아 보기 (G)'}
            aria-label={effectiveMode === 'grid' ? '한 장씩 보기' : '모아 보기'}
            aria-pressed={effectiveMode === 'grid'}
            onClick={onToggleGrid}
          >
            <Icon name="grid" size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
