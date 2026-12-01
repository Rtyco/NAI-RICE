/**
 * docs.novelai.net 기준 V4.5·V5 문법:
 * - `{}` ×1.05, `[]` ÷1.05, 중첩하면 곱한다.
 * - `1.5::텍스트 ::` 가중치. 음수는 V4.5부터. 닫지 않으면 끝까지.
 * - 숫자 없는 `::`는 열린 가중치와 괄호를 모두 닫는다.
 * - `||a|b||` NovelAI 무작위 선택, `|` 캐릭터 구분자는 캐릭터 프롬프트 칸과 함께 쓸 수 없다.
 * - `source#`·`target#`·`mutual#` 상호작용 태그, `artist:`·`rating:`·`Text:`·V5 특수 태그, `<세트.조각>` 이 앱의 조각 참조.
 * - SDStudio 문법: `##주석##`(보내기 전에 지운다), `{a|b}`(후보 하나를 고른다).
 */

export type SyntaxKind =
  | 'brace'
  | 'bracket'
  | 'weight'
  | 'close-all'
  | 'piece'
  | 'pipe'
  | 'interaction'
  | 'artist'
  | 'nai-tag'
  | 'comment'
  /** 칸에 `|`만 있으면 씬 프롬프트가 들어갈 자리(SDStudio). */
  | 'marker'
  /** `{a|b}`와 `||a|b||`의 구분자. 강조가 아니다. */
  | 'choice';

export type SyntaxToken = {
  kind: SyntaxKind;
  start: number;
  end: number;
  /** 같은 종류끼리의 중첩 깊이(0부터) */
  depth?: number;
  /** `::`는 닫은 것 중 가장 바깥 것 */
  pair?: number;
  value?: number;
  problem?: 'error' | 'warning';
};

export type SyntaxIssue = {
  level: 'error' | 'warning';
  start: number;
  message: string;
};

export type SyntaxReport = {
  tokens: SyntaxToken[];
  issues: SyntaxIssue[];
};

const WEIGHT = /^-?(?:\d+(?:\.\d*)?|\.\d+)::/;
const PIECE = /^<([^<>.\n]+)\.([^<>\n]+)>/;
const INTERACTION = /^(?:source|target|mutual)#/;
const ARTIST = /^artist:/i;
const RATING = /^rating:([a-z]*)/i;
const VALID_RATINGS = new Set(['general', 'sensitive', 'questionable', 'explicit']);
const TEXT_COMMAND = /^Text:/;
const NAI_SPECIAL_TAG =
  /^(?:(?:low|medium|high|ultra) complexity|transparent background|has alpha|alpha transparency|fur dataset|background dataset|no text|reference inset|year \d{4}|depthness|attractive male|meta:(?:novel|golden) era|visual novel (?:art|bg|cg|chibi|sprite))(?=[ \t]*(?:[,\n}\]|]|::|$))/i;
const NAI_SPECIAL_TAG_START = /[abdfhlmnrtuvy]/i;
const TAG_END = /^[ \t]*(?:[,\n}\]|]|::|$)/;
/** PromptComposer의 `|` 자리와 같은 조건 */
const MARKER_BEFORE = /(?:^|[,\n])[ \t]*$/;
const MARKER_AFTER = /^[ \t]*(?:[,\n]|$)/;

const OPENERS: Record<string, 'brace' | 'bracket'> = { '{': 'brace', '[': 'bracket' };
const CLOSERS: Record<string, 'brace' | 'bracket'> = { '}': 'brace', ']': 'bracket' };
const LABEL = { brace: '{', choice: '{', bracket: '[' } as const;
const isNaiChoice = (token: SyntaxToken | undefined): boolean =>
  token?.kind === 'choice' && token.end - token.start === 2;

export function analyzePrompt(
  text: string,
  pieceExists?: (setName: string, pieceName: string) => boolean,
): SyntaxReport {
  const tokens: SyntaxToken[] = [];
  const issues: SyntaxIssue[] = [];
  const stack: number[] = [];
  const depthOf = (kind: SyntaxKind) => stack.filter((index) => tokens[index].kind === kind).length;
  const push = (token: SyntaxToken) => tokens.push(token) - 1;

  for (let i = 0; i < text.length;) {
    const char = text[i];
    const rest = text.slice(i, i + 200);
    const wordStart = i === 0 || !/[\w.]/.test(text[i - 1]);

    const commentEnd = char === '#' && text[i + 1] === '#' ? text.indexOf('##', i + 2) : -1;
    if (commentEnd >= 0) {
      push({ kind: 'comment', start: i, end: commentEnd + 2 });
      i = commentEnd + 2;
      continue;
    }

    const piece = char === '<' ? PIECE.exec(rest) : null;
    if (piece) {
      const missing = pieceExists ? !pieceExists(piece[1].trim(), piece[2].trim()) : false;
      push({
        kind: 'piece',
        start: i,
        end: i + piece[0].length,
        problem: missing ? 'error' : undefined,
      });
      if (missing) issues.push({ level: 'error', start: i, message: `없는 조각 ${piece[0]}` });
      i += piece[0].length;
      continue;
    }

    const weight = wordStart && /[-.\d]/.test(char) ? WEIGHT.exec(rest) : null;
    if (weight) {
      const value = Number(weight[0].slice(0, -2));
      stack.push(
        push({
          kind: 'weight',
          start: i,
          end: i + weight[0].length,
          value,
          depth: depthOf('weight'),
        }),
      );
      i += weight[0].length;
      continue;
    }

    if (char === ':' && text[i + 1] === ':') {
      const index = push({ kind: 'close-all', start: i, end: i + 2 });
      if (!stack.length) {
        tokens[index].problem = 'warning';
        issues.push({ level: 'warning', start: i, message: '닫을 것이 없는 ::' });
      } else {
        tokens[index].pair = stack[0];
        for (const open of stack) tokens[open].pair = index;
        stack.length = 0;
      }
      i += 2;
      continue;
    }

    if (OPENERS[char]) {
      const kind = OPENERS[char];
      stack.push(push({ kind, start: i, end: i + 1, depth: depthOf(kind) }));
      i += 1;
      continue;
    }

    if (CLOSERS[char]) {
      const kind = CLOSERS[char];
      const top = stack.at(-1);
      const open = top === undefined ? undefined : tokens[top];
      const opener = open?.kind;
      const choice = kind === 'brace' && opener === 'choice' && !isNaiChoice(open);
      const index = push({ kind: choice ? 'choice' : kind, start: i, end: i + 1 });
      if (top !== undefined && (opener === kind || choice)) {
        stack.pop();
        tokens[index].pair = top;
        tokens[index].depth = tokens[top].depth;
        tokens[top].pair = index;
      } else {
        tokens[index].problem = 'error';
        const openLabel = isNaiChoice(open)
          ? '||'
          : open && open.kind in LABEL
            ? LABEL[open.kind as keyof typeof LABEL]
            : undefined;
        issues.push({
          level: 'error',
          start: i,
          message: openLabel ? `${char} 앞에 닫히지 않은 ${openLabel}` : `짝이 없는 ${char}`,
        });
      }
      i += 1;
      continue;
    }

    const open = stack.at(-1);
    const isNaiChoiceOpen = open !== undefined && isNaiChoice(tokens[open]);

    if (char === '|' && text[i + 1] === '|') {
      if (isNaiChoiceOpen && open !== undefined) {
        const index = push({ kind: 'choice', start: i, end: i + 2, pair: open });
        tokens[open].pair = index;
        stack.pop();
      } else {
        stack.push(push({ kind: 'choice', start: i, end: i + 2 }));
      }
      i += 2;
      continue;
    }

    if (char === '|' && open !== undefined && ['brace', 'choice'].includes(tokens[open].kind)) {
      if (tokens[open].kind === 'brace') tokens[open].kind = 'choice';
      push({ kind: 'choice', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    if (
      char === '|' &&
      MARKER_BEFORE.test(text.slice(0, i)) &&
      MARKER_AFTER.test(text.slice(i + 1))
    ) {
      push({ kind: 'marker', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    if (char === '|') {
      push({ kind: 'pipe', start: i, end: i + 1, problem: 'warning' });
      issues.push({
        level: 'warning',
        start: i,
        message: '|는 캐릭터 프롬프트 칸과 함께 쓸 수 없음',
      });
      i += 1;
      continue;
    }

    const interaction = wordStart && /[stm]/.test(char) ? INTERACTION.exec(rest) : null;
    if (interaction) {
      const end = i + interaction[0].length;
      const empty = TAG_END.test(text.slice(end, end + 8));
      push({
        kind: 'interaction',
        start: i,
        end,
        problem: empty ? 'warning' : undefined,
      });
      if (empty)
        issues.push({ level: 'warning', start: i, message: '상호작용 태그 뒤에 행동이 없음' });
      i = end;
      continue;
    }

    const artist = wordStart && /[aA]/.test(char) ? ARTIST.exec(rest) : null;
    if (artist) {
      const end = i + artist[0].length;
      const empty = TAG_END.test(text.slice(end, end + 8));
      push({ kind: 'artist', start: i, end, problem: empty ? 'warning' : undefined });
      if (empty)
        issues.push({ level: 'warning', start: i, message: '작가 이름이 비어 있음 (artist:)' });
      i = end;
      continue;
    }

    const rating = wordStart && /[rR]/.test(char) ? RATING.exec(rest) : null;
    if (rating) {
      const end = i + rating[0].length;
      const valid =
        VALID_RATINGS.has(rating[1].toLowerCase()) && TAG_END.test(text.slice(end, end + 8));
      push({ kind: 'nai-tag', start: i, end, problem: valid ? undefined : 'warning' });
      if (!valid)
        issues.push({
          level: 'warning',
          start: i,
          message: '지원되는 rating 값: general, sensitive, questionable, explicit',
        });
      i = end;
      continue;
    }

    if (wordStart && char === 'T' && TEXT_COMMAND.test(rest)) {
      const end = i + 5;
      const empty = !text.slice(end).trim();
      push({ kind: 'nai-tag', start: i, end, problem: empty ? 'warning' : undefined });
      if (empty)
        issues.push({ level: 'warning', start: i, message: 'Text: 뒤에 표시할 문구가 없음' });
      i = end;
      continue;
    }

    const special =
      wordStart && NAI_SPECIAL_TAG_START.test(char) ? NAI_SPECIAL_TAG.exec(rest) : null;
    if (special) {
      const end = i + special[0].length;
      push({ kind: 'nai-tag', start: i, end });
      i = end;
      continue;
    }

    i += 1;
  }

  for (const open of stack) {
    const token = tokens[open];
    if (token.kind === 'weight') {
      token.problem = 'warning';
      issues.push({
        level: 'warning',
        start: token.start,
        message: `닫히지 않은 ${text.slice(token.start, token.end)} · 끝까지 적용`,
      });
    } else if (isNaiChoice(token)) {
      token.problem = 'error';
      issues.push({ level: 'error', start: token.start, message: '닫히지 않은 ||' });
    } else {
      token.problem = 'error';
      issues.push({
        level: 'error',
        start: token.start,
        message: `닫히지 않은 ${LABEL[token.kind as keyof typeof LABEL]}`,
      });
    }
  }
  issues.sort((a, b) => a.start - b.start);
  return { tokens, issues };
}

export function weightAt(report: SyntaxReport, position: number): number {
  let weight = 1;
  for (const token of report.tokens) {
    if (token.kind !== 'brace' && token.kind !== 'bracket' && token.kind !== 'weight') continue;
    if (token.depth === undefined || token.start >= position) continue;
    // 여는 토큰만(닫는 괄호는 pair가 앞)
    if (token.pair !== undefined && report.tokens[token.pair].start < token.start) continue;
    const close = token.pair === undefined ? undefined : report.tokens[token.pair];
    if (close && close.start < position) continue;
    weight *= token.kind === 'brace' ? 1.05 : token.kind === 'bracket' ? 1 / 1.05 : token.value!;
  }
  return weight;
}
