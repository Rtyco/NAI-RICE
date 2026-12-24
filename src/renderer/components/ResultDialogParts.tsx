import { useRef, useState } from 'react';
import type { GenerationSummary } from '../../core/domain/types';
import { projectMedia } from '../store';
import { rangeBetween } from './useBoxSelection';

const SHOWN = 12;

export function ResultThumbs(props: {
  projectId: string;
  records: GenerationSummary[];
  excluded?: ReadonlySet<string>;
  onExcludedChange?: (next: Set<string>) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const anchorRef = useRef<string>(undefined);
  const { records, excluded, onExcludedChange } = props;
  const selectable = Boolean(excluded && onExcludedChange && records.length > 1);
  const shown = expanded ? records : records.slice(0, SHOWN);
  const allIds = records.map((record) => record.id);
  const includedCount = excluded
    ? records.filter((record) => !excluded.has(record.id)).length
    : records.length;

  const toggle = (id: string, include: boolean, range: boolean) => {
    if (!excluded || !onExcludedChange) return;
    const ids = (range && rangeBetween(allIds, anchorRef.current, id)) || [id];
    anchorRef.current = id;
    const next = new Set(excluded);
    for (const key of ids) {
      if (include) next.delete(key);
      else next.add(key);
    }
    onExcludedChange(next);
  };

  return (
    <div className="i2i-sources-wrap">
      {selectable && (
        <div className="result-thumbs-bar">
          <span>
            대상 <b>{includedCount}</b>/{records.length}장
          </span>
          <button
            type="button"
            className="link-button"
            disabled={includedCount === records.length}
            onClick={() => onExcludedChange!(new Set())}
          >
            모두 선택
          </button>
          <button
            type="button"
            className="link-button"
            disabled={includedCount === 0}
            onClick={() => onExcludedChange!(new Set(allIds))}
          >
            모두 해제
          </button>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              const next = new Set<string>();
              for (const id of allIds) if (!excluded!.has(id)) next.add(id);
              onExcludedChange!(next);
            }}
          >
            선택 반전
          </button>
          {records.length > SHOWN && (
            <button
              type="button"
              className="link-button"
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? '접기' : `모두 보기 (${records.length}장)`}
            </button>
          )}
        </div>
      )}
      <div className="i2i-sources">
        {shown.map((record) => {
          const included = !excluded?.has(record.id);
          return (
            <figure
              key={record.id}
              className={`${selectable ? 'selectable-thumb' : ''} ${included ? '' : 'off'}`}
              onClick={
                selectable
                  ? (event) => {
                      if ((event.target as HTMLElement).closest('input')) return;
                      toggle(record.id, !included, event.shiftKey);
                    }
                  : undefined
              }
            >
              {selectable && (
                <input
                  type="checkbox"
                  checked={included}
                  aria-label={record.emotionName || `seed ${record.seed}`}
                  onChange={(event) =>
                    toggle(
                      record.id,
                      event.target.checked,
                      (event.nativeEvent as Partial<PointerEvent>).shiftKey === true,
                    )
                  }
                />
              )}
              <img
                src={projectMedia(props.projectId, record.thumbFile ?? record.file)}
                alt=""
                draggable={false}
              />
              <figcaption>
                {record.emotionName || `seed ${record.seed}`} · {record.width}×{record.height}
              </figcaption>
            </figure>
          );
        })}
        {!selectable && records.length > SHOWN && (
          <p className="hint">외 {records.length - SHOWN}장</p>
        )}
      </div>
    </div>
  );
}

export function CostEstimate(props: { estimate: number; reasons: string[]; warn?: boolean }) {
  return (
    <span
      className={props.warn && props.estimate ? 'hint cost-warn' : 'hint'}
      title={[...props.reasons, '예상값이며 실제 차감량과 다를 수 있습니다.'].join('\n')}
    >
      {props.estimate ? `예상 약 ${props.estimate.toLocaleString()} Anlas` : '예상 0 Anlas'}
    </span>
  );
}
