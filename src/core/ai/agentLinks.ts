import type { AgentTargetKind, AgentTargetLink } from './types';

const KIND_ALIASES: Record<string, AgentTargetKind> = {
  project: 'project',
  character: 'character',
  emotionset: 'emotionSet',
  'emotion-set': 'emotionSet',
  emotion_set: 'emotionSet',
  pieceset: 'pieceSet',
  'piece-set': 'pieceSet',
  piece_set: 'pieceSet',
  folderbrief: 'folderBrief',
  'folder-brief': 'folderBrief',
  folder_brief: 'folderBrief',
  risu: 'risu',
};

const TARGET_SORT_RANK: Record<AgentTargetKind, number> = {
  project: 0,
  character: 1,
  emotionSet: 2,
  pieceSet: 3,
  folderBrief: 4,
  risu: 5,
};

export const TARGET_KIND_LABEL: Record<AgentTargetKind, string> = {
  project: '작업',
  character: '캐릭터',
  emotionSet: '씬 모음',
  pieceSet: '조각 모음',
  folderBrief: '시리즈 시트',
  risu: 'Risu 카드',
};

export function targetSortRank(kind: AgentTargetKind): number {
  return TARGET_SORT_RANK[kind];
}

export function sortTargetLinks(links: AgentTargetLink[]): AgentTargetLink[] {
  return [...links].sort((a, b) => targetSortRank(a.kind) - targetSortRank(b.kind));
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** `nai-rice://<kind>/<id>` 내부 링크만 허용한다(임의 URL·스크립트 차단). */
export function parseNaiRiceLink(href: string): { kind: AgentTargetKind; id: string } | null {
  const trimmed = href.trim();
  if (!trimmed.toLowerCase().startsWith('nai-rice://')) return null;
  const rest = trimmed.slice('nai-rice://'.length);
  if (!rest) return null;
  const slashIdx = rest.indexOf('/');
  const rawKind = (slashIdx === -1 ? rest : rest.slice(0, slashIdx)).toLowerCase();
  const kind = KIND_ALIASES[rawKind];
  if (!kind) return null;

  const rawId = slashIdx === -1 ? '' : rest.slice(slashIdx + 1).replace(/\/+$/, '');
  const id = safeDecode(rawId).trim();
  if (kind === 'risu') {
    return { kind: 'risu', id: id || 'open' };
  }
  if (!id) return null;
  return { kind, id };
}

export type AgentInlineSegment =
  | { type: 'text'; value: string }
  | { type: 'link'; label: string; kind: AgentTargetKind; id: string }
  | { type: 'code'; value: string }
  | { type: 'bold'; value: string };

const INLINE_TOKEN_RE = /\[([^\]\n]+)\]\((nai-rice:\/\/[^)\s]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*/gi;

export function parseAgentInlineSegments(text: string): AgentInlineSegment[] {
  if (!text) return [];
  const segments: AgentInlineSegment[] = [];
  let cursor = 0;
  INLINE_TOKEN_RE.lastIndex = 0;

  for (let match = INLINE_TOKEN_RE.exec(text); match !== null; match = INLINE_TOKEN_RE.exec(text)) {
    if (match.index > cursor) {
      segments.push({ type: 'text', value: text.slice(cursor, match.index) });
    }
    const [full, linkLabel, linkHref, codeVal, boldVal] = match;
    if (linkLabel !== undefined && linkHref !== undefined) {
      const parsed = parseNaiRiceLink(linkHref);
      if (parsed) {
        segments.push({
          type: 'link',
          label: linkLabel.trim() || parsed.id,
          kind: parsed.kind,
          id: parsed.id,
        });
      } else {
        segments.push({ type: 'text', value: full });
      }
    } else if (codeVal !== undefined) {
      segments.push({ type: 'code', value: codeVal });
    } else if (boldVal !== undefined) {
      segments.push({ type: 'bold', value: boldVal });
    }
    cursor = match.index + full.length;
  }

  if (cursor < text.length) {
    segments.push({ type: 'text', value: text.slice(cursor) });
  }
  return segments;
}
