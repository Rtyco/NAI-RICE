export type RisuCardFormat = 'charx' | 'png' | 'json' | 'new';

export type RisuEditableFields = {
  name: string;
  creator: string;
  characterVersion: string;
  tags: string[];
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  alternateGreetings: string[];
  systemPrompt: string;
  postHistoryInstructions: string;
  creatorNotes: string;
};

export type RisuEditableLoreEntry = {
  /** 원본 항목 보존을 위한 내부 식별자 */
  uid: string;
  name: string;
  keys: string[];
  content: string;
  enabled: boolean;
  constant: boolean;
  insertionOrder: number;
};

export type RisuAssetInfo = {
  id: string;
  name: string;
  type: string;
  ext: string;
  uri: string;
  zipPath?: string;
  isImage: boolean;
  byteSize: number;
  source: 'original' | 'added' | 'replaced';
};

export type RisuPreservedExtras = {
  hasRisuExtensions: boolean;
  customScriptCount: number;
  triggerCount: number;
  nonImageAssetCount: number;
  otherZipFileCount: number;
};

export type RisuCardSourceLink = {
  characterId?: string;
  folder?: string;
  projectId?: string;
};

export type RisuCardListItem = {
  id: string;
  name: string;
  sourceName: string;
  format: RisuCardFormat;
  updatedAt: string;
  loreCount: number;
  imageAssetCount: number;
  dirty: boolean;
  active: boolean;
  folder?: string;
  source?: RisuCardSourceLink;
};

export type RisuCardSummary = {
  sessionId: string;
  sourceName: string;
  sourcePath?: string;
  format: RisuCardFormat;
  dirty: boolean;
  fields: RisuEditableFields;
  lorebookName: string;
  loreEntries: RisuEditableLoreEntry[];
  assets: RisuAssetInfo[];
  portraitAssetId?: string;
  preservedExtras: RisuPreservedExtras;
  source?: RisuCardSourceLink;
};
