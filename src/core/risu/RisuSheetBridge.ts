import type {
  Character,
  CharacterProfile,
  FolderBrief,
  RisuSheetDraft,
  SheetLoreEntry,
} from '../domain/types';
import { cleanCharacterProfile, cleanFolderBrief } from '../model/folders';
import type { RisuCardSummary, RisuEditableFields } from './types';

export type RisuCardDraftPayload = {
  name: string;
  fields: Partial<RisuEditableFields>;
  lorebookName: string;
  loreEntries: Array<{
    name: string;
    keys: string[];
    content: string;
    enabled: boolean;
    constant: boolean;
  }>;
};

function dedupeLore(
  entries: Array<{
    name: string;
    keys: string[];
    content: string;
    enabled: boolean;
    constant: boolean;
  }>,
): RisuCardDraftPayload['loreEntries'] {
  const seen = new Set<string>();
  const out: RisuCardDraftPayload['loreEntries'] = [];
  for (const entry of entries) {
    const name = entry.name.trim();
    const content = entry.content.trim();
    if (!name && !content) continue;
    const key = (name || content.slice(0, 40)).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name: name || `항목 ${out.length + 1}`,
      keys: entry.keys.map((k) => k.trim()).filter(Boolean),
      content,
      enabled: entry.enabled,
      constant: entry.constant,
    });
  }
  return out;
}

function sheetLoreToPayload(entries: SheetLoreEntry[] | undefined) {
  return (entries ?? []).map((entry) => ({
    name: entry.name,
    keys: entry.keys.length ? entry.keys : entry.name.trim() ? [entry.name.trim()] : [],
    content: entry.content,
    enabled: entry.enabled !== false,
    constant: entry.constant === true,
  }));
}

export function buildRisuDraftFromCharacter(
  character: Character,
  folderBrief?: FolderBrief,
): RisuCardDraftPayload {
  const profile = character.profile;
  const draft = profile?.risuDraft;
  const folderDraft = folderBrief?.risuDraft;

  const descParts: string[] = [];
  if (profile?.summary) descParts.push(profile.summary);
  if (profile?.appearance) descParts.push(`## 외형 · 의상\n${profile.appearance}`);
  if (profile?.personality) descParts.push(`## 성격 · 연출 톤\n${profile.personality}`);
  if (profile?.styleNotes) descParts.push(`## 연출 참고\n${profile.styleNotes}`);
  if (!descParts.length && character.promptSets[0]?.positive.trim()) {
    descParts.push(character.promptSets[0].positive.trim());
  }

  const loreEntries = dedupeLore([
    ...sheetLoreToPayload(draft?.loreEntries),
    ...(folderDraft?.description || folderBrief?.summary
      ? [
          {
            name: folderDraft?.description
              ? `${character.folder ?? 'Series'} World`
              : `${character.folder ?? '시리즈'} 세계관`,
            keys: character.folder ? [character.folder] : ['세계관'],
            content:
              folderDraft?.description ||
              [
                folderBrief?.summary,
                folderBrief?.styleGuide ? `분위기: ${folderBrief.styleGuide}` : '',
              ]
                .filter(Boolean)
                .join('\n'),
            enabled: true,
            constant: true,
          },
        ]
      : []),
    ...sheetLoreToPayload(folderDraft?.loreEntries),
  ]);

  const tags = draft?.tags?.length ? draft.tags : (folderDraft?.tags ?? []);
  // 현행 RisuAI는 personality/scenario 레거시 칸을 쓰지 않고 설명과 로어북으로 구성한다.
  return {
    name: character.name,
    fields: {
      name: character.name,
      creator: draft?.creator ?? folderDraft?.creator ?? '',
      tags: [...tags],
      description: draft?.description?.trim() || descParts.join('\n\n'),
      personality: '',
      scenario: '',
      firstMessage: draft?.firstMessage ?? folderDraft?.firstMessage ?? '',
      alternateGreetings: [...(draft?.alternateGreetings ?? [])],
      systemPrompt: draft?.systemPrompt ?? folderDraft?.systemPrompt ?? '',
      creatorNotes: draft?.creatorNotes ?? folderDraft?.creatorNotes ?? '',
    },
    lorebookName:
      draft?.lorebookName || `${character.name} ${draft?.description ? 'Lorebook' : '로어북'}`,
    loreEntries,
  };
}

export function buildRisuDraftFromFolder(
  folderName: string,
  brief: FolderBrief | undefined,
  characters: Character[],
): RisuCardDraftPayload {
  const draft = brief?.risuDraft;
  const descParts: string[] = [];
  if (brief?.summary) descParts.push(brief.summary);
  if (brief?.styleGuide) descParts.push(`## 분위기 · 연출\n${brief.styleGuide}`);
  if (characters.length) {
    const castLines = characters.map((char) =>
      char.profile?.summary ? `- ${char.name}: ${char.profile.summary}` : `- ${char.name}`,
    );
    descParts.push(`## 등장인물\n${castLines.join('\n')}`);
  }

  const characterLoreEntries = characters.flatMap((char) => {
    const parts: string[] = [];
    if (char.profile?.summary) parts.push(`역할: ${char.profile.summary}`);
    if (char.profile?.appearance) parts.push(`외형: ${char.profile.appearance}`);
    if (char.profile?.personality) parts.push(`성격: ${char.profile.personality}`);
    if (char.profile?.styleNotes) parts.push(`주의: ${char.profile.styleNotes}`);
    if (!parts.length && char.promptSets[0]?.positive.trim()) {
      parts.push(`외형 태그: ${char.promptSets[0].positive.trim()}`);
    }
    const content = char.profile?.risuDraft?.description?.trim() || parts.join('\n');
    const ownEntry = content
      ? [
          {
            name: char.name,
            keys: [char.name],
            content,
            enabled: true,
            constant: false,
          },
        ]
      : [];
    return [...ownEntry, ...sheetLoreToPayload(char.profile?.risuDraft?.loreEntries)];
  });

  const loreEntries = dedupeLore([
    ...sheetLoreToPayload(draft?.loreEntries),
    ...characterLoreEntries,
  ]);

  return {
    name: folderName,
    fields: {
      name: folderName,
      creator: draft?.creator ?? '',
      tags: [...(draft?.tags ?? [])],
      description: draft?.description?.trim() || descParts.join('\n\n'),
      personality: '',
      scenario: '',
      firstMessage: draft?.firstMessage ?? '',
      alternateGreetings: [...(draft?.alternateGreetings ?? [])],
      systemPrompt: draft?.systemPrompt ?? '',
      creatorNotes: draft?.creatorNotes ?? '',
    },
    lorebookName:
      draft?.lorebookName || `${folderName} ${draft?.description ? 'Lorebook' : '로어북'}`,
    loreEntries,
  };
}

function summaryToSheetDraft(summary: RisuCardSummary): RisuSheetDraft {
  return {
    description: summary.fields.description,
    creator: summary.fields.creator,
    tags: summary.fields.tags,
    scenario: summary.fields.scenario,
    firstMessage: summary.fields.firstMessage,
    alternateGreetings: summary.fields.alternateGreetings,
    systemPrompt: summary.fields.systemPrompt,
    creatorNotes: summary.fields.creatorNotes,
    lorebookName: summary.lorebookName,
    loreEntries: summary.loreEntries.map((entry, idx) => ({
      id: entry.uid || `lore-${idx}`,
      name: entry.name,
      keys: entry.keys,
      content: entry.content,
      enabled: entry.enabled,
      constant: entry.constant,
    })),
  };
}

export function mergeRisuCardIntoProfile(
  summary: RisuCardSummary,
  existing?: CharacterProfile,
): CharacterProfile | undefined {
  return cleanCharacterProfile({
    ...existing,
    summary: existing?.summary || summary.fields.name || undefined,
    appearance: existing?.appearance || summary.fields.description || undefined,
    personality: summary.fields.personality || existing?.personality,
    sourceCardName: summary.sourceName || summary.fields.name,
    risuDraft: summaryToSheetDraft(summary),
    updatedAt: new Date().toISOString(),
  });
}

export function mergeRisuCardIntoFolderBrief(
  summary: RisuCardSummary,
  existing?: FolderBrief,
): FolderBrief | undefined {
  return cleanFolderBrief({
    ...existing,
    summary:
      existing?.summary || summary.fields.description || summary.fields.scenario || undefined,
    sourceCardName: summary.sourceName || summary.fields.name,
    risuDraft: summaryToSheetDraft(summary),
    updatedAt: new Date().toISOString(),
  });
}
