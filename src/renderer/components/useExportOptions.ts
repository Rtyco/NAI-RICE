import { useState } from 'react';
import type { AppSettings, ExportFormat, ExportProcessing } from '../../core/domain/types';
import { MAX_SHEET_SIDE, sheetLayout } from '../../core/imaging/SceneSheet';
import { DEFAULT_EXPORT_PROCESSING } from '../../core/model/defaults';
import { appCapabilities } from '../desktop';
import { sheetAspect, type SheetItem, type SheetOptions } from '../sceneSheet';
import { readUiState, saveUiState } from '../store';

const SHEET_KEY = 'export-sheet';
const SHEET_DEFAULT: SheetOptions = { columns: 5, cellWidth: 384, dark: false };

const readSheetOptions = () =>
  readUiState(
    SHEET_KEY,
    (raw) => {
      const saved = JSON.parse(raw ?? 'null') as Partial<SheetOptions> | null;
      return {
        columns: Number(saved?.columns) || SHEET_DEFAULT.columns,
        cellWidth: Number(saved?.cellWidth) || SHEET_DEFAULT.cellWidth,
        dark: saved?.dark === true,
      };
    },
    SHEET_DEFAULT,
  );

export function useExportOptions(initial: AppSettings['export'], sheetItems: SheetItem[]) {
  const [format, setFormat] = useState<ExportFormat>(initial.format);
  const [quality, setQuality] = useState(initial.quality);
  const canOpenFolders = appCapabilities().canOpenFolders;
  const [mode, setMode] = useState<'folder' | 'zip' | 'sheet'>(canOpenFolders ? 'folder' : 'zip');
  const [sheet, setSheet] = useState(readSheetOptions);
  const [processing, setProcessing] = useState<ExportProcessing>(() => ({
    ...DEFAULT_EXPORT_PROCESSING,
    ...initial.processing,
  }));
  const patchProcessing = (patch: Partial<ExportProcessing>) =>
    setProcessing((current) => ({ ...current, ...patch }));
  const sheetSize = sheetLayout(
    sheetItems.length,
    sheet.columns,
    sheet.cellWidth,
    sheetAspect(sheetItems),
  );
  const sheetTooLarge =
    mode === 'sheet' && Math.max(sheetSize.width, sheetSize.height) > MAX_SHEET_SIDE;

  return {
    format,
    setFormat,
    quality,
    setQuality,
    mode,
    setMode,
    canOpenFolders,
    processing,
    patchProcessing,
    sheet,
    setSheet,
    sheetSize,
    sheetTooLarge,
    hasImages: sheetItems.length > 0,
    saveSheetOptions: () => saveUiState(SHEET_KEY, JSON.stringify(sheet)),
  };
}
