import type { PieceSet } from '../domain/types';

export type PieceQuery = {
  start: number;
  end: number;
  text: string;
};

export type PieceMatch = {
  setName: string;
  pieceName: string;
  ref: string;
  preview: string;
  multi: boolean;
};

/** `<` 뒤에서 `>`·줄바꿈 전까지 조각 참조 입력을 찾는다. 커서 바로 뒤가 `>`면 함께 덮어쓴다. */
export function pieceQueryAt(text: string, caret: number): PieceQuery | null {
  let start = caret;
  while (start > 0) {
    const char = text[start - 1];
    if (char === '<') {
      start -= 1;
      const end = text[caret] === '>' ? caret + 1 : caret;
      return { start, end, text: text.slice(start + 1, caret) };
    }
    if (char === '>' || char === '\n' || char === '\r') return null;
    start -= 1;
  }
  return null;
}

function previewOf(prompt: string): string {
  const first =
    prompt
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? '';
  return first.length > 48 ? `${first.slice(0, 47)}…` : first;
}

export function searchPieces(
  pieceSets: readonly PieceSet[],
  query: string,
  limit = 20,
): PieceMatch[] {
  const needle = query.trim().toLowerCase();
  const entries: Array<{ match: PieceMatch; rank: number }> = [];
  for (const set of pieceSets) {
    const setName = set.name.trim();
    if (!setName) continue;
    for (const piece of set.pieces) {
      const pieceName = piece.name.trim();
      if (!pieceName) continue;
      const ref = `${setName}.${pieceName}`;
      const lowerRef = ref.toLowerCase();
      const lowerSet = setName.toLowerCase();
      const lowerPiece = pieceName.toLowerCase();
      let rank = 0;
      if (needle) {
        if (lowerRef === needle || lowerPiece === needle) rank = 1;
        else if (lowerRef.startsWith(needle) || lowerPiece.startsWith(needle)) rank = 2;
        else if (lowerSet.startsWith(needle)) rank = 3;
        else if (lowerRef.includes(needle)) rank = 4;
        else continue;
      }
      entries.push({
        rank,
        match: {
          setName,
          pieceName,
          ref,
          preview: previewOf(piece.prompt),
          multi: piece.multi,
        },
      });
    }
  }
  if (needle) entries.sort((a, b) => a.rank - b.rank);
  return entries.slice(0, limit).map((entry) => entry.match);
}
