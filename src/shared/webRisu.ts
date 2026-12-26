import type { RisuCardSummary, RisuCardListItem } from '../core/risu/types';
import type { RisuAssetFull, RisuPackScenesResult } from './ipc';

export type CardTarget = { id: string; revision: string };
export type CardResult = {
  cards: RisuCardListItem[];
  summary: RisuCardSummary | null;
  conflict?: boolean;
  pack?: Omit<RisuPackScenesResult, 'summary'>;
  download?: { downloadId: string; filename: string };
  asset?: RisuAssetFull | string | null;
};
