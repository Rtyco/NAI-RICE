import { describe, expect, it } from 'vitest';
import type { PieceSet } from '../../src/core/domain/types';
import { pieceQueryAt, searchPieces } from '../../src/core/prompts/PieceSuggest';

const SETS: PieceSet[] = [
  {
    id: 's1',
    name: '화풍',
    pieces: [
      { id: 'p1', name: '수채화', prompt: 'watercolor, soft lighting', multi: false },
      { id: 'p2', name: '배경 랜덤', prompt: 'forest\ncafe\nbeach', multi: true },
    ],
  },
  {
    id: 's2',
    name: '표정',
    pieces: [{ id: 'p3', name: '미소', prompt: 'gentle smile, warm eyes', multi: false }],
  },
];

describe('PieceSuggest', () => {
  it('extracts active < piece queries and covers a trailing >', () => {
    expect(pieceQueryAt('1girl, <화풍.수', 12)).toEqual({ start: 7, end: 12, text: '화풍.수' });
    expect(pieceQueryAt('1girl, <>', 8)).toEqual({ start: 7, end: 9, text: '' });
    expect(pieceQueryAt('1girl, <화풍.수채화>, smile', 20)).toBeNull();
    expect(pieceQueryAt('<화풍\n미소', 6)).toBeNull();
  });

  it('searches piece sets by set name, piece name, or full ref', () => {
    expect(searchPieces(SETS, '').map((item) => item.ref)).toEqual([
      '화풍.수채화',
      '화풍.배경 랜덤',
      '표정.미소',
    ]);
    expect(searchPieces(SETS, '미소')[0]).toMatchObject({
      ref: '표정.미소',
      preview: 'gentle smile, warm eyes',
      multi: false,
    });
    expect(searchPieces(SETS, '화풍.배')[0]).toMatchObject({
      ref: '화풍.배경 랜덤',
      preview: 'forest',
      multi: true,
    });
  });
});
