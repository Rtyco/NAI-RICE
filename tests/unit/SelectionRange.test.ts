import { describe, expect, it } from 'vitest';
import { edgeScrollStep, edgeScrollStepX } from '../../src/renderer/components/edgeScroll';
import {
  applyTouchRange,
  findNearestItemId,
  sameSelection,
} from '../../src/renderer/components/touchSelection';
import { rangeBetween } from '../../src/renderer/components/useBoxSelection';

const ids = ['a', 'b', 'c', 'd', 'e'];

describe('Shift 클릭 범위', () => {
  it('기준과 누른 항목 사이를 목록 순서로, 거꾸로 눌러도 같게', () => {
    expect(rangeBetween(ids, 'b', 'd')).toEqual(['b', 'c', 'd']);
    expect(rangeBetween(ids, 'd', 'b')).toEqual(['b', 'c', 'd']);
    expect(rangeBetween(ids, 'c', 'c')).toEqual(['c']);
  });

  it('기준이 없거나 목록 밖(검색으로 숨음)이면 범위가 없어', () => {
    expect(rangeBetween(ids, undefined, 'c')).toBeUndefined();
    expect(rangeBetween(ids, 'z', 'c')).toBeUndefined();
  });
});

describe('터치 롱프레스 드래그 범위 선택', () => {
  it('정방향 드래그 → 역방향 축소 → 기준 반대편 넘김이 Google Photos처럼 동작해', () => {
    const base = new Set<string>();
    expect([...applyTouchRange(ids, base, 'b', 'd', 'add')]).toEqual(['b', 'c', 'd']);
    expect([...applyTouchRange(ids, base, 'b', 'c', 'add')]).toEqual(['b', 'c']);
    expect([...applyTouchRange(ids, base, 'b', 'a', 'add')]).toEqual(['a', 'b']);
  });

  it('기존 비연속 선택을 보존한 채 추가하거나 선택된 항목에서 시작해 구간 해제해', () => {
    const existing = new Set(['e']);
    expect([...applyTouchRange(ids, existing, 'a', 'c', 'add')]).toEqual(['e', 'a', 'b', 'c']);

    const full = new Set(['a', 'b', 'c', 'd', 'e']);
    expect([...applyTouchRange(ids, full, 'b', 'd', 'remove')]).toEqual(['a', 'e']);
    expect([...applyTouchRange(ids, full, 'b', 'b', 'remove')]).toEqual(['a', 'c', 'd', 'e']);
  });

  it('썸네일·카드 사이 간격에 손가락이 걸쳐도 가장 가까운 항목을 판정해', () => {
    const boxes = [
      { id: 'a', left: 0, top: 0, right: 70, bottom: 90 },
      { id: 'b', left: 78, top: 0, right: 148, bottom: 90 },
    ];
    expect(findNearestItemId(boxes, 35, 45)).toBe('a');
    expect(findNearestItemId(boxes, 76, 45)).toBe('b');
    expect(findNearestItemId(boxes, 300, 45, 24)).toBeUndefined();
    expect(sameSelection(new Set(['a', 'b']), new Set(['b', 'a']))).toBe(true);
    expect(sameSelection(new Set(['a']), new Set(['a', 'b']))).toBe(false);
  });

  it('세로와 가로 가장자리 자동 스크롤 방향을 계산해', () => {
    const bounds = {
      left: 100,
      right: 400,
      top: 50,
      bottom: 350,
      width: 300,
      height: 300,
    } as DOMRect;
    expect(edgeScrollStep(bounds, 55)).toBeLessThan(0);
    expect(edgeScrollStep(bounds, 345)).toBeGreaterThan(0);
    expect(edgeScrollStep(bounds, 200)).toBe(0);
    expect(edgeScrollStepX(bounds, 105)).toBeLessThan(0);
    expect(edgeScrollStepX(bounds, 395)).toBeGreaterThan(0);
    expect(edgeScrollStepX(bounds, 250)).toBe(0);
  });
});
