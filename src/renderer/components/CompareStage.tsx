import { useEffect, useRef, useState } from 'react';
import { toggleFilmstrip, useLayout } from '../layout';
import { readUiState, saveUiState } from '../store';
import type { CompareMode } from './compareTarget';
import { Icon } from './Icon';
import { clampZoom, useWheel, ZOOM_STEP } from './zoom';
import { useZoomKeys } from './zoomKeys';

const MODE_KEY = 'compare-mode';
const PAD = 14;
type Offset = { x: number; y: number };
const CENTER: Offset = { x: 0, y: 0 };

export type CompareSide = {
  src: string;
  label: string;
  meta?: string;
  isFavorite?: boolean;
  favoriteTitle?: string;
  onFavorite?: () => void;
  isPinned?: boolean;
  onPin?: () => void;
};

function readCompareMode(): CompareMode {
  return readUiState(MODE_KEY, (raw) => (raw === 'slider' ? 'slider' : 'split'), 'split');
}

export function CompareStage(props: {
  left: CompareSide;
  right: CompareSide;
  targetValue: string;
  targetOptions: Array<{ value: string; label: string }>;
  onTargetChange: (value: string) => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  pinnedFavorite?: boolean;
  favoritePinTitle?: string;
  onPinFavorite?: () => void;
  onSwap: () => void;
  onClose: () => void;
  onGrid?: () => void;
  filmstrip?: boolean;
}) {
  const [mode, setModeState] = useState<CompareMode>(readCompareMode);
  const [divider, setDivider] = useState(0.5);
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [offset, setOffsetState] = useState<Offset>(CENTER);
  const [natural, setNatural] = useState<{ src: string; width: number; height: number }>();
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [panning, setPanning] = useState(false);
  const [sliding, setSliding] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const collapsed = useLayout((state) => state.filmstripCollapsed);

  const a = props.left;
  const b = props.right;

  const setMode = (next: CompareMode) => {
    setModeState(next);
    saveUiState(MODE_KEY, next);
  };

  useEffect(() => {
    const node = paneRef.current;
    if (!node) return;
    const observer = new ResizeObserver(() =>
      setBox({ width: node.clientWidth, height: node.clientHeight }),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [mode]);

  const scaleRef = useRef(1);
  const offsetRef = useRef<Offset>(CENTER);
  const setOffset = (next: Offset) => {
    offsetRef.current = next;
    setOffsetState(next);
  };

  const size = natural?.src === a.src ? natural : undefined;
  const fitScale =
    size && box.width
      ? Math.min((box.width - PAD * 2) / size.width, (box.height - PAD * 2) / size.height, 1)
      : 1;
  const scale = zoom === 'fit' ? fitScale : zoom;
  scaleRef.current = scale;

  const zoomTo = (next: number, clientX?: number, clientY?: number) => {
    const rect = paneRef.current?.getBoundingClientRect();
    const target = clampZoom(next);
    const ratio = target / scaleRef.current;
    const point = rect
      ? {
          x: (clientX ?? rect.left + rect.width / 2) - rect.left - rect.width / 2,
          y: (clientY ?? rect.top + rect.height / 2) - rect.top - rect.height / 2,
        }
      : CENTER;
    const from = offsetRef.current;
    setOffset({
      x: point.x - (point.x - from.x) * ratio,
      y: point.y - (point.y - from.y) * ratio,
    });
    scaleRef.current = target;
    setZoom(target);
  };

  const reset = (next: 'fit' | number) => {
    setOffset(CENTER);
    setZoom(next);
  };
  const toggleZoom = () => reset(zoom === 'fit' ? 1 : 'fit');
  useZoomKeys(stageRef, { toggle: toggleZoom, actualSize: () => zoomTo(1) });

  useWheel(stageRef, (event) => {
    if (!size) return;
    event.preventDefault();
    zoomTo(
      scaleRef.current * (event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP),
      event.clientX,
      event.clientY,
    );
  });

  const drag = useRef<{ x: number; y: number; from: Offset; pointerId: number } | null>(null);
  const startPan = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      from: offsetRef.current,
      pointerId: event.pointerId,
    };
    setPanning(true);
  };
  const movePan = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start || start.pointerId !== event.pointerId) return;
    setOffset({
      x: start.from.x + event.clientX - start.x,
      y: start.from.y + event.clientY - start.y,
    });
  };
  const endPan = () => {
    drag.current = null;
    setPanning(false);
  };

  const updateDividerFromPointer = (clientX: number) => {
    const rect = paneRef.current?.getBoundingClientRect();
    if (!rect || !rect.width) return;
    setDivider(Math.max(0.02, Math.min(0.98, (clientX - rect.left) / rect.width)));
  };

  const moved = offset.x !== 0 || offset.y !== 0;
  const imgStyle = size
    ? {
        width: size.width * scale,
        height: size.height * scale,
        transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))`,
      }
    : { visibility: 'hidden' as const };

  const renderBadge = (side: CompareSide, tag: 'A' | 'B') => (
    <div className={`ab-badge ${side.isPinned ? 'pinned' : ''}`}>
      <b>{tag}</b>
      <span>{side.label}</span>
      {side.meta && <small>{side.meta}</small>}
      {side.onPin && (
        <button
          className={`ab-pin ${side.isPinned ? 'active' : ''}`}
          title={side.isPinned ? '비교 기준 고정 해제' : '이 이미지로 고정'}
          aria-pressed={Boolean(side.isPinned)}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            side.onPin?.();
          }}
        >
          <Icon name="tack" size={12} />
        </button>
      )}
      {side.onFavorite && (
        <button
          className={`ab-fav ${side.isFavorite ? 'active' : ''}`}
          title={side.favoriteTitle ?? (side.isFavorite ? '대표 해제' : '대표로 지정')}
          aria-pressed={Boolean(side.isFavorite)}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            side.onFavorite?.();
          }}
        >
          ★
        </button>
      )}
    </div>
  );

  return (
    <div ref={stageRef} className="ab-compare">
      <div className="ab-toolbar">
        <div className="segmented" role="group" aria-label="비교 방식">
          <button
            className={mode === 'split' ? 'active' : ''}
            aria-pressed={mode === 'split'}
            onClick={() => setMode('split')}
          >
            나란히 보기
          </button>
          <button
            className={mode === 'slider' ? 'active' : ''}
            aria-pressed={mode === 'slider'}
            onClick={() => setMode('slider')}
          >
            겹쳐 보기
          </button>
        </div>
        <label className="ab-target-select">
          <span>비교 대상</span>
          <select
            value={props.targetValue}
            onChange={(event) => props.onTargetChange(event.target.value)}
          >
            {props.targetOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {props.onTogglePin && (
          <button
            className={`icon-button ${props.pinned ? 'active' : ''}`}
            title={props.pinned ? '비교 기준 고정 해제' : '비교 대상 고정'}
            aria-label={props.pinned ? '비교 기준 고정 해제' : '비교 대상 고정'}
            aria-pressed={Boolean(props.pinned)}
            onClick={props.onTogglePin}
          >
            <Icon name="tack" size={15} />
          </button>
        )}
        {props.onPinFavorite && (
          <button
            className={`icon-button ${props.pinnedFavorite ? 'active' : ''}`}
            title={props.favoritePinTitle ?? '대표 이미지로 고정'}
            aria-label={props.favoritePinTitle ?? '대표 이미지로 고정'}
            aria-pressed={Boolean(props.pinnedFavorite)}
            onClick={props.onPinFavorite}
          >
            <Icon name="star" size={15} className={props.pinnedFavorite ? 'filled' : undefined} />
          </button>
        )}
        <button
          className="icon-button"
          title="좌우 바꾸기"
          aria-label="좌우 바꾸기"
          onClick={props.onSwap}
        >
          <Icon name="swap" size={15} />
        </button>
        <div className="header-spacer" />
        <button
          className="icon-button"
          title="비교 닫기 (C)"
          aria-label="비교 닫기"
          onClick={props.onClose}
        >
          <Icon name="close" size={15} />
        </button>
      </div>

      <div className="ab-stage">
        {mode === 'split' ? (
          <div className="ab-split">
            <div
              ref={paneRef}
              className={`zoom-viewport ab-pane ${panning ? 'panning' : ''}`}
              onMouseDown={(event) => event.button === 1 && event.preventDefault()}
              onPointerDown={startPan}
              onPointerMove={movePan}
              onPointerUp={endPan}
              onPointerCancel={endPan}
              onDoubleClick={toggleZoom}
            >
              <img
                src={a.src}
                alt={a.label}
                draggable={false}
                onLoad={(event) =>
                  setNatural({
                    src: a.src,
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                  })
                }
                style={imgStyle}
              />
              {renderBadge(a, 'A')}
            </div>
            <div
              className={`zoom-viewport ab-pane ${panning ? 'panning' : ''}`}
              onMouseDown={(event) => event.button === 1 && event.preventDefault()}
              onPointerDown={startPan}
              onPointerMove={movePan}
              onPointerUp={endPan}
              onPointerCancel={endPan}
              onDoubleClick={toggleZoom}
            >
              <img src={b.src} alt={b.label} draggable={false} style={imgStyle} />
              {renderBadge(b, 'B')}
            </div>
          </div>
        ) : (
          <div
            ref={paneRef}
            className={`zoom-viewport ab-slider ${panning ? 'panning' : ''}`}
            onMouseDown={(event) => event.button === 1 && event.preventDefault()}
            onPointerDown={startPan}
            onPointerMove={movePan}
            onPointerUp={endPan}
            onPointerCancel={endPan}
            onDoubleClick={toggleZoom}
          >
            <img src={b.src} alt={b.label} draggable={false} style={imgStyle} />
            <div
              className="ab-slider-clip"
              style={{ clipPath: `inset(0 ${(1 - divider) * 100}% 0 0)` }}
            >
              <img
                src={a.src}
                alt={a.label}
                draggable={false}
                onLoad={(event) =>
                  setNatural({
                    src: a.src,
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                  })
                }
                style={imgStyle}
              />
            </div>
            <div
              className={`ab-divider ${sliding ? 'sliding' : ''}`}
              style={{ left: `${divider * 100}%` }}
              role="slider"
              tabIndex={0}
              aria-label="비교 경계선"
              aria-valuemin={2}
              aria-valuemax={98}
              aria-valuenow={Math.round(divider * 100)}
              onPointerDown={(event) => {
                event.stopPropagation();
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                setSliding(true);
                updateDividerFromPointer(event.clientX);
              }}
              onPointerMove={(event) => {
                if (!sliding) return;
                event.stopPropagation();
                updateDividerFromPointer(event.clientX);
              }}
              onPointerUp={(event) => {
                if (!sliding) return;
                event.stopPropagation();
                setSliding(false);
              }}
              onPointerCancel={() => setSliding(false)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft') {
                  event.preventDefault();
                  setDivider((value) => Math.max(0.02, value - 0.05));
                } else if (event.key === 'ArrowRight') {
                  event.preventDefault();
                  setDivider((value) => Math.min(0.98, value + 0.05));
                }
              }}
            >
              <span className="ab-divider-knob">
                <Icon name="compare" size={14} />
              </span>
            </div>
            <div className="ab-badge-left">{renderBadge(a, 'A')}</div>
            <div className="ab-badge-right">{renderBadge(b, 'B')}</div>
          </div>
        )}

        <div className="zoom-toolbar" onDoubleClick={(event) => event.stopPropagation()}>
          <button
            className="icon-button"
            title="축소 (휠)"
            aria-label="축소"
            onClick={() => zoomTo(scale / ZOOM_STEP)}
          >
            <Icon name="zoom-out" size={16} />
          </button>
          <button className="zoom-level" title="화면에 맞추기" onClick={() => reset('fit')}>
            {Math.round(scale * 100)}%
          </button>
          <button
            className="icon-button"
            title="확대 (휠)"
            aria-label="확대"
            onClick={() => zoomTo(scale * ZOOM_STEP)}
          >
            <Icon name="zoom-in" size={16} />
          </button>
          <button className="zoom-level" title="원본 크기 (Ctrl+1)" onClick={() => zoomTo(1)}>
            1:1
          </button>
          <button
            className="icon-button"
            title="가운데로"
            aria-label="가운데로"
            disabled={!moved}
            onClick={() => setOffset(CENTER)}
          >
            <Icon name="center" size={16} />
          </button>
          <button
            className="icon-button active"
            title="한 장씩 보기 (C)"
            aria-pressed
            onClick={props.onClose}
          >
            <Icon name="compare" size={16} />
          </button>
          {props.onGrid && (
            <button
              className="icon-button"
              title="모아 보기 (G)"
              aria-pressed={false}
              onClick={props.onGrid}
            >
              <Icon name="grid" size={16} />
            </button>
          )}
          {props.filmstrip && (
            <button
              className={`icon-button ${collapsed ? '' : 'active'}`}
              title={collapsed ? '이미지 목록 펼치기 (F6)' : '이미지 목록 접기 (F6)'}
              aria-pressed={!collapsed}
              onClick={toggleFilmstrip}
            >
              <Icon name="filmstrip" size={16} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
