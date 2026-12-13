export type WeightEdit = {
  start: number;
  end: number;
  replacement: string;
  selectionStart: number;
  selectionEnd: number;
};

const WEIGHT_STEP = 0.05;
const MIN_WEIGHT = -5;
const MAX_WEIGHT = 10;
const WEIGHT_OPEN = /^-?(?:\d+(?:\.\d*)?|\.\d+)::/;
const WEIGHT_FULL = /^(-?(?:\d+(?:\.\d*)?|\.\d+))::([\s\S]*?)::$/;

function roundWeight(value: number): number {
  const clamped = Math.max(MIN_WEIGHT, Math.min(MAX_WEIGHT, value));
  const rounded = Math.round(clamped * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function formatWeight(value: number): string {
  const fixed = roundWeight(value).toFixed(2);
  return fixed.replace(/\.?0+$/, '') || '0';
}

/** 짝이 끝까지 유지되는 바깥 괄호(`{...}` 또는 `[...]`)인지 확인한다. `{a}, {b}`나 `{a|b}`는 제외. */
function unwrapOuterPairs(
  chunk: string,
  open: '{' | '[',
  close: '}' | ']',
): {
  depth: number;
  inner: string;
} {
  let depth = 0;
  let current = chunk;
  while (current.length >= 2 && current.startsWith(open) && current.endsWith(close)) {
    let level = 0;
    let wrapsWhole = true;
    let hasTopChoice = false;
    for (let i = 0; i < current.length; i++) {
      const ch = current[i];
      if (ch === open) level += 1;
      else if (ch === close) {
        level -= 1;
        if (level === 0 && i < current.length - 1) {
          wrapsWhole = false;
          break;
        }
      } else if (open === '{' && ch === '|' && level === 1) {
        hasTopChoice = true;
      }
    }
    if (!wrapsWhole || level !== 0 || hasTopChoice) break;
    depth += 1;
    current = current.slice(1, -1);
  }
  return { depth, inner: current };
}

function expandTarget(
  text: string,
  selectionStart: number,
  selectionEnd: number,
): { start: number; end: number } | null {
  let start = selectionStart;
  let end = selectionEnd;

  if (start === end) {
    while (start > 0 && text[start - 1] !== ',' && text[start - 1] !== '\n') start -= 1;
    while (end < text.length && text[end] !== ',' && text[end] !== '\n') end += 1;
  }

  while (start < end && /\s/.test(text[start])) start += 1;
  while (end > start && /\s/.test(text[end - 1])) end -= 1;
  if (start === end) return null;

  // 선택 안쪽만 골랐어도 바로 바깥을 감싼 가중치·괄호가 있으면 함께 잡는다.
  for (;;) {
    const before = text.slice(0, start);
    const after = text.slice(end);
    if (before.endsWith('{') && after.startsWith('}')) {
      start -= 1;
      end += 1;
      continue;
    }
    if (before.endsWith('[') && after.startsWith(']')) {
      start -= 1;
      end += 1;
      continue;
    }
    const openMatch = /(?:^|[\s,({[])(-?(?:\d+(?:\.\d*)?|\.\d+)::)$/.exec(before);
    if (openMatch && after.startsWith('::')) {
      start -= openMatch[1].length;
      end += 2;
      continue;
    }
    break;
  }

  // `1.2::a, b::`처럼 여러 태그를 감싼 가중치 블록 안의 첫/마지막 태그에 커서가 있을 때 블록 전체를 잡는다.
  const slice = text.slice(start, end);
  if (WEIGHT_OPEN.test(slice) && !slice.endsWith('::')) {
    const closeAt = text.indexOf('::', end);
    if (closeAt >= 0) end = closeAt + 2;
  } else if (slice.endsWith('::') && !WEIGHT_OPEN.test(slice)) {
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const prefix = text.slice(lineStart, start);
    const lastOpen = /(?:^|[\s,({[])(-?(?:\d+(?:\.\d*)?|\.\d+)::)(?!.*::)/.exec(prefix);
    if (lastOpen) start = lineStart + lastOpen.index + lastOpen[0].length - lastOpen[1].length;
  }

  return { start, end };
}

/**
 * 선택 영역(없으면 커서 위치의 태그)의 NovelAI 가중치를 조절한다.
 * - 이미 `{}`·`[]`로 감싼 태그는 괄호 단계를 증감한다.
 * - 일반 태그와 숫자 가중치(`1.05::...::`)는 ±0.05 단위로 조절하고, 1이 되면 해제한다.
 */
export function adjustPromptWeight(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  direction: 1 | -1,
): WeightEdit | null {
  const span = expandTarget(text, selectionStart, selectionEnd);
  if (!span) return null;
  const { start, end } = span;
  const chunk = text.slice(start, end);

  let replacement: string;
  const numeric = WEIGHT_FULL.exec(chunk);
  if (numeric) {
    const next = roundWeight(Number(numeric[1]) + direction * WEIGHT_STEP);
    const inner = numeric[2];
    replacement = Math.abs(next - 1) < 1e-6 ? inner : `${formatWeight(next)}::${inner}::`;
  } else {
    const braces = unwrapOuterPairs(chunk, '{', '}');
    const brackets = braces.depth ? { depth: 0, inner: chunk } : unwrapOuterPairs(chunk, '[', ']');
    if (braces.depth > 0) {
      const next = braces.depth + direction;
      replacement =
        next > 0
          ? `${'{'.repeat(next)}${braces.inner}${'}'.repeat(next)}`
          : next === 0
            ? braces.inner
            : `${'['.repeat(-next)}${braces.inner}${']'.repeat(-next)}`;
    } else if (brackets.depth > 0) {
      const next = -brackets.depth + direction;
      replacement =
        next < 0
          ? `${'['.repeat(-next)}${brackets.inner}${']'.repeat(-next)}`
          : next === 0
            ? brackets.inner
            : `${'{'.repeat(next)}${brackets.inner}${'}'.repeat(next)}`;
    } else {
      const next = roundWeight(1 + direction * WEIGHT_STEP);
      replacement = `${formatWeight(next)}::${chunk}::`;
    }
  }

  return {
    start,
    end,
    replacement,
    selectionStart: start,
    selectionEnd: start + replacement.length,
  };
}
