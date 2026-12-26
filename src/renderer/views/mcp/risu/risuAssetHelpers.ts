import type { RisuAssetInfo } from '../../../../core/risu/types';
import { formatBytes } from '../../../lib/bytes';
import { readUiState, RESULT_GRID_COLUMN_CHOICES, saveUiState } from '../../../store';

export type AssetViewMode = 'grid' | 'single' | 'compare';
export type AssetGridColumns = (typeof RESULT_GRID_COLUMN_CHOICES)[number];

const COLUMNS_KEY = 'risu-asset-grid-columns';
export const PHONE_COLUMNS: readonly AssetGridColumns[] = [2, 3];

export function readAssetColumns(): AssetGridColumns {
  return readUiState<AssetGridColumns>(
    COLUMNS_KEY,
    (raw) => {
      const n = Number(raw);
      return (RESULT_GRID_COLUMN_CHOICES as readonly number[]).includes(n)
        ? (n as AssetGridColumns)
        : 4;
    },
    4,
  );
}

export function saveAssetColumns(next: AssetGridColumns): void {
  saveUiState(COLUMNS_KEY, String(next));
}

export function assetMetaLabel(asset: RisuAssetInfo): string {
  return `${asset.ext.toUpperCase()}${asset.byteSize > 0 ? ` · ${formatBytes(asset.byteSize)}` : ''}`;
}
