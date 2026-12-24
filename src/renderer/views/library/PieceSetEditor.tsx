import { useMemo, useRef, useState } from 'react';
import type { PieceSet } from '../../../core/domain/types';
import {
  addPiece,
  patchItem,
  removePiece,
  renamePiece,
  updatePiece,
} from '../../../core/model/mutations';
import { pieceRef } from '../../../core/prompts/PromptPieces';
import { Icon } from '../../components/Icon';
import { PromptTextarea } from '../../components/PromptTextarea';
import { ExpandTextButton } from '../../components/TextEditorDialog';
import { Card } from '../../components/ui';
import { rangeBetween } from '../../components/useBoxSelection';
import { revealRow } from '../../components/revealRow';
import { toast, updateLibrary } from '../../store';

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(`복사했습니다: ${text}`);
  } catch {
    toast(`복사하지 못했습니다. 직접 입력하십시오: ${text}`, 'error');
  }
}

export function PieceSetEditor({ set }: { set: PieceSet }) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const pickAnchor = useRef<string>(undefined);
  const save = (recipe: (item: PieceSet) => PieceSet) =>
    updateLibrary((current) => patchItem(current, 'pieceSets', set.id, recipe));
  const add = () => {
    setQuery('');
    let id = '';
    save((item) => {
      const added = addPiece(item);
      id = added.piece.id;
      return added.set;
    });
    revealRow(id);
  };

  const visible = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return set.pieces;
    return set.pieces.filter((piece) => {
      const text = `${piece.name} ${piece.prompt}`.toLowerCase();
      return tokens.every((token) => text.includes(token));
    });
  }, [query, set.pieces]);
  const visibleIds = visible.map((piece) => piece.id);
  const validPicked = [...picked].filter((id) => set.pieces.some((piece) => piece.id === id));

  const togglePick = (id: string, checked: boolean, range: boolean) => {
    const ids = (range && rangeBetween(visibleIds, pickAnchor.current, id)) || [id];
    pickAnchor.current = id;
    setPicked((current) => {
      const next = new Set(current);
      for (const target of ids) {
        if (checked) next.add(target);
        else next.delete(target);
      }
      return next;
    });
  };

  const setPickedMulti = (multi: boolean) => {
    const ids = new Set(validPicked);
    save((item) => ({
      ...item,
      pieces: item.pieces.map((piece) => (ids.has(piece.id) ? { ...piece, multi } : piece)),
    }));
  };

  const removePicked = () => {
    if (!validPicked.length) return;
    const previous = set.pieces;
    const removing = new Set(validPicked);
    save((item) => ({
      ...item,
      pieces: item.pieces.filter((piece) => !removing.has(piece.id)),
    }));
    setPicked(new Set());
    toast(`조각 ${validPicked.length}개를 삭제했습니다.`, 'info', {
      label: '실행 취소',
      onClick: () => save((item) => ({ ...item, pieces: previous })),
    });
  };

  return (
    <Card
      sticky
      title={`조각 (${set.pieces.length})`}
      actions={
        <>
          {set.pieces.length > 1 && (
            <label className="scene-search">
              <Icon name="search" size={14} />
              <input
                type="search"
                value={query}
                placeholder="조각 검색"
                aria-label="조각 검색"
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && query) {
                    event.stopPropagation();
                    setQuery('');
                  }
                }}
              />
              {query.trim() && (
                <small>
                  {visible.length}/{set.pieces.length}
                </small>
              )}
            </label>
          )}
          <button className="accent" onClick={add}>
            ＋ 조각 추가
          </button>
        </>
      }
    >
      <div className="piece-table">
        {validPicked.length > 0 && (
          <div className="editor-selection-bar">
            <b>선택 {validPicked.length}개</b>
            <button
              type="button"
              className="link-button"
              onClick={() => setPicked(new Set([...picked, ...visibleIds]))}
            >
              모두 선택
            </button>
            <button
              type="button"
              className="link-button"
              onClick={() =>
                setPicked((current) => {
                  const next = new Set(current);
                  for (const id of visibleIds) {
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                  }
                  return next;
                })
              }
            >
              선택 반전
            </button>
            <button type="button" className="link-button" onClick={() => setPickedMulti(true)}>
              줄마다 선택 켜기
            </button>
            <button type="button" className="link-button" onClick={() => setPickedMulti(false)}>
              줄마다 선택 끄기
            </button>
            <button type="button" className="link-button danger" onClick={removePicked}>
              선택 삭제 ({validPicked.length})
            </button>
            <button type="button" className="link-button" onClick={() => setPicked(new Set())}>
              선택 해제
            </button>
          </div>
        )}
        {visible.map((piece) => {
          const ref = pieceRef(set.name.trim(), piece.name.trim());
          const isPicked = picked.has(piece.id);
          return (
            <div
              className={`piece-row ${isPicked ? 'picked' : ''}`}
              key={piece.id}
              data-row-id={piece.id}
            >
              <div className="piece-row-head">
                <input
                  type="checkbox"
                  className="row-select-check"
                  checked={isPicked}
                  aria-label={`${piece.name || '조각'} 선택`}
                  onChange={(event) =>
                    togglePick(
                      piece.id,
                      event.target.checked,
                      (event.nativeEvent as Partial<PointerEvent>).shiftKey === true,
                    )
                  }
                />
                <input
                  className="emotion-name-input"
                  value={piece.name}
                  aria-label="조각 이름"
                  placeholder="조각 이름"
                  onChange={(event) =>
                    updateLibrary((current) =>
                      renamePiece(current, set.id, piece.id, event.target.value),
                    )
                  }
                />
                <button
                  className="piece-ref mono"
                  title="참조 복사"
                  onClick={() => void copyText(ref)}
                >
                  {ref}
                </button>
                <label className="toggle-field compact">
                  <input
                    type="checkbox"
                    checked={piece.multi}
                    onChange={(event) =>
                      save((item) => updatePiece(item, piece.id, { multi: event.target.checked }))
                    }
                  />
                  줄마다 하나씩 선택
                </label>
                <div className="row-actions">
                  <ExpandTextButton
                    title={`${piece.name || '조각'} 내용`}
                    value={piece.prompt}
                    placeholder={piece.multi ? '한 줄에 후보 하나씩' : '예: red eyes, slit pupils'}
                    onApply={(prompt) => save((item) => updatePiece(item, piece.id, { prompt }))}
                  />
                  <button
                    className="icon-button danger"
                    title="삭제"
                    onClick={() => {
                      const previous = set.pieces;
                      const label = piece.name.trim() || '조각';
                      save((item) => removePiece(item, piece.id));
                      toast(`「${label}」 조각을 삭제했습니다.`, 'info', {
                        label: '실행 취소',
                        onClick: () => save((item) => ({ ...item, pieces: previous })),
                      });
                    }}
                  >
                    ×
                  </button>
                </div>
              </div>
              <PromptTextarea
                rows={piece.multi ? 3 : 2}
                value={piece.prompt}
                repeated={piece.multi ? false : undefined}
                aria-label={`${piece.name} 내용`}
                placeholder={piece.multi ? '한 줄에 후보 하나씩' : '예: red eyes, slit pupils'}
                onChange={(prompt) => save((item) => updatePiece(item, piece.id, { prompt }))}
              />
            </div>
          );
        })}
        {!set.pieces.length && <p className="hint">조각이 없습니다.</p>}
        {set.pieces.length > 0 && !visible.length && (
          <p className="hint">
            「{query.trim()}」 검색 결과가 없습니다.{' '}
            <button type="button" className="link-button" onClick={() => setQuery('')}>
              검색 지우기
            </button>
          </p>
        )}
      </div>
    </Card>
  );
}
