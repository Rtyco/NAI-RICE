export type RisuCardFormat = 'charx' | 'png' | 'json' | 'new';

export type RisuEditableFields = {
  name: string;
  nickname: string;
  creator: string;
  characterVersion: string;
  tags: string[];
  description: string;
  /** 비권장 레거시 CCv2 필드 (UI 숨김, 기존 카드 무손실 보존용) */
  personality: string;
  /** 비권장 레거시 CCv2 필드 (UI 숨김, 기존 카드 무손실 보존용) */
  scenario: string;
  firstMessage: string;
  alternateGreetings: string[];
  exampleMessage: string;
  systemPrompt: string;
  /** CCv3 post_history_instructions (RisuAI 공식 명칭: 글로벌 노트 덮어쓰기) */
  postHistoryInstructions: string;
  creatorNotes: string;
  /** extensions.risuai.additionalText (추가 디스크립션) */
  additionalText: string;
  /** extensions.depth_prompt.depth */
  depthPromptDepth: number;
  /** extensions.depth_prompt.prompt */
  depthPromptText: string;
  /** extensions.risuai.backgroundHTML (백그라운드 임베딩) */
  backgroundHTML: string;
  /** extensions.risuai.defaultVariables (기본 변수) */
  defaultVariables: string;
  /** extensions.risuai.toggles 문자열 형태 (커스텀 토글) */
  customModuleToggle: string;
};

export type RisuEditableLoreEntry = {
  /** 원본 항목 보존을 위한 내부 식별자 */
  uid: string;
  name: string;
  keys: string[];
  secondaryKeys: string[];
  content: string;
  enabled: boolean;
  constant: boolean;
  selective: boolean;
  useRegex: boolean;
  insertionOrder: number;
  /** undefined면 100% (extensions.risu_activationPercent) */
  activationPercent?: number;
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
