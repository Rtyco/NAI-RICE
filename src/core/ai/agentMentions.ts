import type { Library } from '../domain/types';
import type { AgentMentionKind, AgentMentionRef } from './types';

export type AgentMentionCandidate = AgentMentionRef & {
  badge: string;
  sublabel?: string;
};

const MAX_MENTION_CHARS = 3_600;

const KIND_META: Record<AgentMentionKind, { badge: string; keywords: string[] }> = {
  project: { badge: '작업', keywords: ['작업', '프로젝트', 'project'] },
  character: { badge: '캐릭터', keywords: ['캐릭터', '인물', 'character', 'char'] },
  emotionSet: { badge: '씬 모음', keywords: ['씬', '감정', 'emotion', 'scene'] },
  pieceSet: { badge: '조각', keywords: ['조각', 'piece'] },
  folderBrief: { badge: '시리즈', keywords: ['시리즈', '폴더', 'folder', 'brief'] },
};

export function mentionKindLabel(kind: AgentMentionKind): string {
  return KIND_META[kind].badge;
}

/** 커서 바로 앞의 `@검색어` 토큰 범위를 찾는다. */
export function extractMentionQuery(
  draft: string,
  cursorPos: number,
): { start: number; end: number; query: string } | null {
  const pos = Math.max(0, Math.min(cursorPos, draft.length));
  const before = draft.slice(0, pos);
  const atIndex = before.lastIndexOf('@');
  if (atIndex === -1) return null;
  if (atIndex > 0 && !/\s/.test(before[atIndex - 1])) return null;
  const token = before.slice(atIndex + 1);
  if (/[\s\n]/.test(token)) return null;
  return { start: atIndex, end: pos, query: token };
}

export function searchMentionCandidates(
  library: Library,
  rawQuery: string,
): AgentMentionCandidate[] {
  const query = rawQuery.trim().toLowerCase();
  const candidates: AgentMentionCandidate[] = [];

  for (const project of library.projects) {
    candidates.push({
      kind: 'project',
      id: project.id,
      label: project.name,
      badge: KIND_META.project.badge,
      sublabel: project.folder || undefined,
    });
  }
  for (const character of library.characters) {
    candidates.push({
      kind: 'character',
      id: character.id,
      label: character.name,
      badge: KIND_META.character.badge,
      sublabel: character.profile?.summary?.slice(0, 40) || character.folder || undefined,
    });
  }
  for (const set of library.emotionSets) {
    candidates.push({
      kind: 'emotionSet',
      id: set.id,
      label: set.name,
      badge: KIND_META.emotionSet.badge,
      sublabel: `${set.emotions.length}씬`,
    });
  }
  for (const pieceSet of library.pieceSets) {
    candidates.push({
      kind: 'pieceSet',
      id: pieceSet.id,
      label: pieceSet.name,
      badge: KIND_META.pieceSet.badge,
      sublabel: `${pieceSet.pieces.length}조각`,
    });
  }
  for (const [folderName, brief] of Object.entries(library.folderBriefs ?? {})) {
    candidates.push({
      kind: 'folderBrief',
      id: folderName,
      label: folderName,
      badge: KIND_META.folderBrief.badge,
      sublabel: brief.summary?.slice(0, 40) || undefined,
    });
  }

  if (!query) return candidates.slice(0, 12);

  return candidates
    .filter((item) => {
      const meta = KIND_META[item.kind];
      return (
        item.label.toLowerCase().includes(query) ||
        (item.sublabel?.toLowerCase().includes(query) ?? false) ||
        meta.keywords.some((kw) => kw.includes(query))
      );
    })
    .slice(0, 12);
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n… (길이 제한으로 줄임)`;
}

export function formatMentionBlock(library: Library, refs: AgentMentionRef[]): string {
  if (!refs.length) return '';
  const blocks: string[] = [];

  for (const ref of refs) {
    let body = '';
    if (ref.kind === 'project') {
      const project = library.projects.find((item) => item.id === ref.id);
      if (!project) continue;
      const preset = library.presets.find((item) => item.id === project.presetId);
      const emotionSet = library.emotionSets.find((item) => item.id === project.emotionSetId);
      const charNames = project.characters
        .map((slot) => library.characters.find((c) => c.id === slot.characterId)?.name)
        .filter(Boolean);
      const brief = project.folder ? library.folderBriefs?.[project.folder] : undefined;
      body = [
        `작업 ID: ${project.id}`,
        `모드: ${project.mode}`,
        project.folder ? `폴더: ${project.folder}` : '',
        preset ? `생성 설정: ${preset.name} (${preset.generation.model})` : '',
        charNames.length ? `캐릭터: ${charNames.join(', ')}` : '',
        emotionSet ? `씬 모음: ${emotionSet.name} (${emotionSet.emotions.length}씬)` : '',
        brief?.summary ? `시리즈 요약: ${brief.summary}` : '',
        brief?.styleGuide ? `시리즈 화풍 규칙: ${brief.styleGuide}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    } else if (ref.kind === 'character') {
      const character = library.characters.find((item) => item.id === ref.id);
      if (!character) continue;
      const sets = character.promptSets.map(
        (ps) =>
          `- [${ps.name}] positive: ${ps.positive}${ps.negative ? ` | negative: ${ps.negative}` : ''}`,
      );
      const p = character.profile;
      body = [
        `캐릭터 ID: ${character.id}`,
        ...sets,
        p?.summary ? `요약: ${p.summary}` : '',
        p?.appearance ? `외형 · 의상: ${p.appearance}` : '',
        p?.personality ? `성격 · 연출 톤: ${p.personality}` : '',
        p?.styleNotes ? `주의 · 금지 사항: ${p.styleNotes}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    } else if (ref.kind === 'emotionSet') {
      const set = library.emotionSets.find((item) => item.id === ref.id);
      if (!set) continue;
      const lines = set.emotions.slice(0, 40).map((emo) => `- ${emo.name}: ${emo.prompt}`);
      body = [`씬 모음 ID: ${set.id} (총 ${set.emotions.length}씬)`, ...lines].join('\n');
    } else if (ref.kind === 'pieceSet') {
      const set = library.pieceSets.find((item) => item.id === ref.id);
      if (!set) continue;
      const lines = set.pieces
        .slice(0, 40)
        .map((piece) => `- <${set.name}.${piece.name}>: ${piece.prompt}`);
      body = [`조각 모음 ID: ${set.id}`, ...lines].join('\n');
    } else if (ref.kind === 'folderBrief') {
      const brief = library.folderBriefs?.[ref.id];
      if (!brief) continue;
      body = [
        `시리즈 폴더: ${ref.id}`,
        brief.summary ? `요약: ${brief.summary}` : '',
        brief.styleGuide ? `화풍 · 공통 규칙: ${brief.styleGuide}` : '',
        brief.avoid ? `금지 사항: ${brief.avoid}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    }

    if (body) {
      blocks.push(
        `<mentioned_item kind="${ref.kind}" id="${ref.id}" name="${ref.label}">\n${truncateText(body, MAX_MENTION_CHARS)}\n</mentioned_item>`,
      );
    }
  }

  return blocks.join('\n\n');
}
