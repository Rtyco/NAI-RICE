import { useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { RisuAssetInfo } from '../../../../core/risu/types';
import { Icon } from '../../../components/Icon';
import { renameRisuAsset } from '../../../risuStore';
import { assetMetaLabel, type AssetViewMode } from './risuAssetHelpers';
import { RisuAssetThumbImage } from './RisuAssetGrid';

function AssetNameField({
  asset,
  inputRef,
}: {
  asset: RisuAssetInfo;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const [value, setValue] = useState(asset.name);

  const commit = () => {
    const trimmed = value.trim();
    if (!trimmed) {
      setValue(asset.name);
      return;
    }
    if (trimmed !== asset.name) void renameRisuAsset(asset.id, trimmed);
  };

  return (
    <input
      ref={inputRef}
      type="text"
      className="risu-asset-name-input"
      value={value}
      aria-label="선택한 에셋 이름"
      title="에셋 이름 바꾸기 (F2)"
      onChange={(event) => setValue(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setValue(asset.name);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

export function RisuAssetBottomBars({
  filtered,
  totalCount,
  filtering,
  selected,
  activeId,
  portraitAssetId,
  effectiveMode,
  filmstripCollapsed,
  nameInputRef,
  containerProps,
  boxElement,
  pickedIds,
  isPicked,
  onClickItem,
  onSelect,
  onContextMenu,
  onSetPortrait,
  onOpenSendMenu,
  onDeleteIds,
  onInvertSelection,
  onClearSelection,
}: {
  filtered: RisuAssetInfo[];
  totalCount: number;
  filtering: boolean;
  selected?: RisuAssetInfo;
  activeId?: string;
  portraitAssetId?: string;
  effectiveMode: AssetViewMode;
  filmstripCollapsed: boolean;
  nameInputRef: RefObject<HTMLInputElement | null>;
  containerProps?: Record<string, unknown>;
  boxElement?: ReactNode;
  pickedIds: string[];
  isPicked: (id: string) => boolean;
  onClickItem: (event: MouseEvent, id: string) => boolean;
  onSelect: (id: string) => void;
  onContextMenu: (event: MouseEvent, asset: RisuAssetInfo) => void;
  onSetPortrait: (asset: RisuAssetInfo) => void;
  onOpenSendMenu: (event: MouseEvent, ids: string[]) => void;
  onDeleteIds: (ids: string[], clearAfter?: boolean) => void;
  onInvertSelection: () => void;
  onClearSelection: () => void;
}) {
  const selectedIsPortrait = Boolean(selected && selected.id === portraitAssetId);

  return (
    <>
      {selected && (
        <div className="result-bar risu-asset-bar" role="toolbar" aria-label="선택한 에셋">
          <AssetNameField
            key={`${selected.id}:${selected.name}`}
            asset={selected}
            inputRef={nameInputRef}
          />
          <small className="risu-asset-bar-meta">{assetMetaLabel(selected)}</small>
          <span className="zone-divider" />
          <button
            type="button"
            className={`with-icon ${selectedIsPortrait ? 'active' : ''}`}
            disabled={selectedIsPortrait}
            title={selectedIsPortrait ? '현재 캐릭터 아이콘' : '캐릭터 아이콘으로 지정 (F)'}
            onClick={() => onSetPortrait(selected)}
          >
            <Icon name="star" size={14} className={selectedIsPortrait ? 'filled' : ''} />
            <span className="result-label">아이콘</span>
          </button>
          <button
            type="button"
            className="with-icon"
            title="레퍼런스 · 인페인트 · 바이브로 보내기"
            aria-haspopup="menu"
            onClick={(event) => onOpenSendMenu(event, [selected.id])}
          >
            <Icon name="i2i" size={14} />
            <span className="result-label">보내기 ▾</span>
          </button>
          <span className="header-spacer" />
          <button
            type="button"
            className="with-icon danger-quiet"
            title="에셋 삭제 (Delete)"
            onClick={() => onDeleteIds([selected.id])}
          >
            <Icon name="trash" size={14} />
            <span className="result-label">삭제</span>
          </button>
        </div>
      )}

      {filtered.length > 0 && effectiveMode !== 'grid' && !filmstripCollapsed && (
        <div
          className="filmstrip selectable"
          role="listbox"
          aria-label="추가 에셋 필름 스트립"
          aria-multiselectable
          {...containerProps}
        >
          {filtered.map((asset) => {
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
                onContextMenu={(event) => onContextMenu(event, asset)}
              >
                <RisuAssetThumbImage asset={asset} />
                {isPortrait && (
                  <span className="card-favorite" title="캐릭터 아이콘">
                    ★
                  </span>
                )}
              </button>
            );
          })}
          {boxElement}
        </div>
      )}

      {filtered.length > 0 && (
        <div className={`filmstrip-bar ${pickedIds.length > 0 ? 'selecting' : ''}`}>
          {pickedIds.length > 0 ? (
            <>
              <span className="filmstrip-selection-count">{pickedIds.length}개 선택</span>
              <button
                type="button"
                className="with-icon"
                title="선택한 에셋을 레퍼런스 · 바이브로 보내기"
                aria-haspopup="menu"
                onClick={(event) => onOpenSendMenu(event, pickedIds)}
              >
                <Icon name="i2i" size={14} /> 보내기 ▾
              </button>
              <button
                type="button"
                className="with-icon danger-quiet"
                title="선택한 에셋 삭제"
                onClick={() => onDeleteIds(pickedIds, true)}
              >
                <Icon name="trash" size={14} /> 삭제
              </button>
              <button
                type="button"
                className="link-button"
                title="선택 반전 (Ctrl+Shift+I)"
                onClick={onInvertSelection}
              >
                선택 반전
              </button>
              <button
                type="button"
                className="link-button"
                title="선택 해제 (Esc)"
                onClick={onClearSelection}
              >
                선택 해제
              </button>
            </>
          ) : (
            <span className="hint">
              {filtering ? `표시 ${filtered.length}/${totalCount}개` : `추가 에셋 ${totalCount}개`}
            </span>
          )}
        </div>
      )}
    </>
  );
}
