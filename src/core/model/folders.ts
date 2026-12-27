import type {
  CharacterProfile,
  FolderBrief,
  FolderColor,
  Library,
  RisuSheetDraft,
  SheetLoreEntry,
} from '../domain/types';
import { moveItems, uniqueName } from './mutations';

export type FolderCollection =
  | 'presets'
  | 'characters'
  | 'emotionSets'
  | 'references'
  | 'characterReferences'
  | 'vibes'
  | 'projects'
  | 'pieceSets';

export type FolderColorScope = FolderCollection | 'risuCards';

type Foldered = { id: string; folder?: string };

export const FOLDER_COLORS: FolderColor[] = [
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple',
  'pink',
];

/** 접힘(화면 상태)과 색(`Library.folderColors`)이 같은 키를 쓴다. */
export function folderKey(scope: string, name: string): string {
  return `${scope}/${name}`;
}

export function cleanRisuSheetDraft(draft: RisuSheetDraft | undefined): RisuSheetDraft | undefined {
  if (!draft) return undefined;
  const tags = draft.tags?.map((t) => t.trim()).filter(Boolean);
  const alt = draft.alternateGreetings?.map((g) => g.trim()).filter(Boolean);
  const loreEntries: SheetLoreEntry[] | undefined = draft.loreEntries
    ?.map((entry) => ({
      id: entry.id.trim() || `lore-${Math.random().toString(36).slice(2, 9)}`,
      name: entry.name.trim(),
      keys: entry.keys.map((k) => k.trim()).filter(Boolean),
      content: entry.content.trim(),
      ...(entry.enabled === false ? { enabled: false } : {}),
      ...(entry.constant === true ? { constant: true } : {}),
    }))
    .filter((entry) => Boolean(entry.name || entry.content));

  const cleaned: RisuSheetDraft = {
    ...(draft.description?.trim() ? { description: draft.description.trim() } : {}),
    ...(draft.creator?.trim() ? { creator: draft.creator.trim() } : {}),
    ...(tags?.length ? { tags } : {}),
    ...(draft.scenario?.trim() ? { scenario: draft.scenario.trim() } : {}),
    ...(draft.firstMessage?.trim() ? { firstMessage: draft.firstMessage.trim() } : {}),
    ...(alt?.length ? { alternateGreetings: alt } : {}),
    ...(draft.systemPrompt?.trim() ? { systemPrompt: draft.systemPrompt.trim() } : {}),
    ...(draft.creatorNotes?.trim() ? { creatorNotes: draft.creatorNotes.trim() } : {}),
    ...(draft.lorebookName?.trim() ? { lorebookName: draft.lorebookName.trim() } : {}),
    ...(loreEntries?.length ? { loreEntries } : {}),
  };
  return Object.keys(cleaned).length ? cleaned : undefined;
}

export function cleanCharacterProfile(
  profile: CharacterProfile | undefined,
): CharacterProfile | undefined {
  if (!profile) return undefined;
  const risuDraft = cleanRisuSheetDraft(profile.risuDraft);
  const cleaned: CharacterProfile = {
    ...(profile.summary?.trim() ? { summary: profile.summary.trim() } : {}),
    ...(profile.appearance?.trim() ? { appearance: profile.appearance.trim() } : {}),
    ...(profile.personality?.trim() ? { personality: profile.personality.trim() } : {}),
    ...(profile.styleNotes?.trim() ? { styleNotes: profile.styleNotes.trim() } : {}),
    ...(profile.preferredPresetId?.trim()
      ? { preferredPresetId: profile.preferredPresetId.trim() }
      : {}),
    ...(profile.preferredEmotionSetId?.trim()
      ? { preferredEmotionSetId: profile.preferredEmotionSetId.trim() }
      : {}),
    ...(profile.sourceCardName?.trim() ? { sourceCardName: profile.sourceCardName.trim() } : {}),
    ...(risuDraft ? { risuDraft } : {}),
  };
  if (!Object.keys(cleaned).length) return undefined;
  return { ...cleaned, updatedAt: profile.updatedAt ?? new Date().toISOString() };
}

export function cleanFolderBrief(brief: FolderBrief | undefined): FolderBrief | undefined {
  if (!brief) return undefined;
  const risuDraft = cleanRisuSheetDraft(brief.risuDraft);
  const cleaned: FolderBrief = {
    ...(brief.summary?.trim() ? { summary: brief.summary.trim() } : {}),
    ...(brief.styleGuide?.trim() ? { styleGuide: brief.styleGuide.trim() } : {}),
    ...(brief.avoid?.trim() ? { avoid: brief.avoid.trim() } : {}),
    ...(brief.preferredPresetId?.trim()
      ? { preferredPresetId: brief.preferredPresetId.trim() }
      : {}),
    ...(brief.preferredEmotionSetId?.trim()
      ? { preferredEmotionSetId: brief.preferredEmotionSetId.trim() }
      : {}),
    ...(brief.sourceCardName?.trim() ? { sourceCardName: brief.sourceCardName.trim() } : {}),
    ...(risuDraft ? { risuDraft } : {}),
  };
  if (!Object.keys(cleaned).length) return undefined;
  return { ...cleaned, updatedAt: brief.updatedAt ?? new Date().toISOString() };
}

export function setFolderBrief(
  library: Library,
  folderName: string,
  brief: FolderBrief | undefined,
): Library {
  const key = folderName.trim();
  if (!key) return library;
  const cleaned = cleanFolderBrief(brief);
  const briefs = { ...library.folderBriefs };
  if (cleaned) briefs[key] = cleaned;
  else delete briefs[key];
  const next: Library = { ...library, folderBriefs: briefs };
  if (!Object.keys(briefs).length) delete next.folderBriefs;
  return next;
}

export function setFolderColor(
  library: Library,
  key: FolderColorScope,
  name: string,
  color: FolderColor | undefined,
): Library {
  const at = folderKey(key, name);
  if (library.folderColors?.[at] === color) return library;
  const colors = { ...library.folderColors };
  if (color) colors[at] = color;
  else delete colors[at];
  const next: Library = { ...library, folderColors: colors };
  if (!Object.keys(colors).length) delete next.folderColors;
  return next;
}

export type ListRow<T> = { kind: 'item'; item: T } | { kind: 'folder'; name: string; items: T[] };

/** 폴더는 따로 저장하지 않고 항목의 `folder`로만 정한다. 첫 항목 자리에 보이고, 항목이 모두 빠지면 사라진다. */
export function listRows<T extends Foldered>(items: T[]): ListRow<T>[] {
  const rows: ListRow<T>[] = [];
  const folders = new Map<string, T[]>();
  for (const item of items) {
    if (!item.folder) {
      rows.push({ kind: 'item', item });
      continue;
    }
    const members = folders.get(item.folder);
    if (members) {
      members.push(item);
      continue;
    }
    const created = [item];
    folders.set(item.folder, created);
    rows.push({ kind: 'folder', name: item.folder, items: created });
  }
  return rows;
}

export function folderNames(items: Foldered[]): string[] {
  return [...new Set(items.flatMap((item) => (item.folder ? [item.folder] : [])))];
}

export function newFolderName(items: Foldered[]): string {
  return uniqueName('새 폴더', folderNames(items));
}

function list(library: Library, key: FolderCollection): Foldered[] {
  return library[key];
}

/** `folder`가 없으면 폴더에서 뺀다. */
export function setFolder(
  library: Library,
  key: FolderCollection,
  ids: string[],
  folder: string | undefined,
): Library {
  const moving = new Set(ids);
  return {
    ...library,
    [key]: list(library, key).map((item) => {
      if (!moving.has(item.id)) return item;
      const next = { ...item };
      delete next.folder;
      return folder ? { ...next, folder } : next;
    }),
  };
}

/** 폴더가 첫 항목 자리에 보이도록 나머지를 그 뒤로 모은다. */
export function groupIntoFolder(
  library: Library,
  key: FolderCollection,
  ids: string[],
  name: string,
): Library {
  const items = list(library, key);
  const chosen = items.filter((item) => ids.includes(item.id));
  if (!chosen.length) return library;
  const [first, ...rest] = chosen;
  const grouped = setFolder(gatherAfter(library, key, first.id, rest), key, ids, name);
  // 항목이 모두 빠져 사라진 같은 이름 폴더의 색을 물려받지 않는다.
  return items.some((item) => item.folder === name)
    ? grouped
    : setFolderColor(grouped, key, name, undefined);
}

function gatherAfter(
  library: Library,
  key: FolderCollection,
  anchorId: string,
  rest: Foldered[],
): Library {
  if (!rest.length) return library;
  const moving = new Set(rest.map((item) => item.id));
  const others = list(library, key).filter((item) => !moving.has(item.id));
  const at = others.findIndex((item) => item.id === anchorId);
  others.splice(at + 1, 0, ...rest);
  return { ...library, [key]: others };
}

/** 같은 이름의 폴더가 있으면 합친다. */
export function renameFolder(
  library: Library,
  key: FolderCollection,
  from: string,
  to: string,
): Library {
  const name = to.trim();
  if (!name || name === from) return library;
  const ids = list(library, key)
    .filter((item) => item.folder === from)
    .map((item) => item.id);
  const color = library.folderColors?.[folderKey(key, from)];
  const brief = key === 'projects' ? library.folderBriefs?.[from] : undefined;
  let renamed = setFolderColor(setFolder(library, key, ids, name), key, from, undefined);
  if (key === 'projects' && brief) {
    renamed = setFolderBrief(renamed, from, undefined);
    if (!renamed.folderBriefs?.[name]) {
      renamed = setFolderBrief(renamed, name, brief);
    }
  }
  // 이미 있는 폴더와 합치면 그 폴더의 색을 남긴다.
  return renamed.folderColors?.[folderKey(key, name)]
    ? renamed
    : setFolderColor(renamed, key, name, color);
}

export function ungroupFolder(library: Library, key: FolderCollection, name: string): Library {
  const ids = list(library, key)
    .filter((item) => item.folder === name)
    .map((item) => item.id);
  let next = setFolderColor(setFolder(library, key, ids, undefined), key, name, undefined);
  if (key === 'projects') next = setFolderBrief(next, name, undefined);
  return next;
}

export function moveIntoFolder(
  library: Library,
  key: FolderCollection,
  ids: string[],
  name: string,
): Library {
  const items = list(library, key);
  const moving = new Set(ids);
  const members = items.filter((item) => item.folder === name && !moving.has(item.id));
  const placed = members.length
    ? gatherAfter(
        library,
        key,
        members[members.length - 1].id,
        items.filter((item) => moving.has(item.id)),
      )
    : library;
  return setFolder(placed, key, ids, name);
}

/** 항목과 같은 폴더에 넣는다. 폴더째 끌어 온 것(`keepFolder`)은 자리만 옮긴다. */
export function moveNextTo(
  library: Library,
  key: FolderCollection,
  ids: string[],
  grabbedId: string,
  targetId: string,
  keepFolder = false,
): Library {
  const moved = moveItems(library, key, ids, grabbedId, targetId);
  if (keepFolder || moved === library) return moved;
  const target = list(moved, key).find((item) => item.id === targetId);
  return setFolder(moved, key, ids, target?.folder);
}
