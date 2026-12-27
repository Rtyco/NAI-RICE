export type TouchDragMode = 'add' | 'remove';

export type HitBox = {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
};

// Google Photos · iOS Photos식 연속 범위 선택: 기준(anchor)과 현재 손가락(current) 사이를
// 매번 기존 선택(base) 위에 다시 계산하므로 되돌리면 축소되고 반대편으로 넘기면 반대 범위로 전환된다.
export function applyTouchRange(
  ids: readonly string[],
  base: ReadonlySet<string>,
  anchorId: string,
  currentId: string,
  mode: TouchDragMode,
): Set<string> {
  const next = new Set(base);
  const from = ids.indexOf(anchorId);
  const to = ids.indexOf(currentId);
  const slice =
    from >= 0 && to >= 0
      ? ids.slice(Math.min(from, to), Math.max(from, to) + 1)
      : from >= 0
        ? [anchorId]
        : [];
  for (const id of slice) {
    if (mode === 'add') next.add(id);
    else next.delete(id);
  }
  return next;
}

// 손가락이 썸네일·카드 사이 간격에 걸려도 가장 가까운 항목으로 이어지도록 판정한다.
export function findNearestItemId(
  items: readonly HitBox[],
  x: number,
  y: number,
  maxGap = 24,
): string | undefined {
  let bestId: string | undefined;
  let bestDist = maxGap;
  for (const item of items) {
    if (x >= item.left && x <= item.right && y >= item.top && y <= item.bottom) {
      return item.id;
    }
    const dx = x < item.left ? item.left - x : x > item.right ? x - item.right : 0;
    const dy = y < item.top ? item.top - y : y > item.bottom ? y - item.bottom : 0;
    const dist = Math.hypot(dx, dy);
    if (dist <= bestDist) {
      bestDist = dist;
      bestId = item.id;
    }
  }
  return bestId;
}

export function sameSelection(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}
