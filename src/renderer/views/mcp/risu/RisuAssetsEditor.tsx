import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type RefObject,
} from 'react';
import { buildRisuCbsSnippet } from '../../../../core/risu/RisuCardDocument';
import type { RisuAssetInfo, RisuCardSummary } from '../../../../core/risu/types';
import { CompareStage, type CompareSide } from '../../../components/CompareStage';
import { showContextMenu } from '../../../components/contextMenuStore';
import { confirmDialog, openDialog } from '../../../components/dialogStack';
import { Icon } from '../../../components/Icon';
import { ImageStage } from '../../../components/ImageStage';
import { Menu } from '../../../components/ui';
import { useBoxSelection } from '../../../components/useBoxSelection';
import { toggleFilmstrip, useLayout } from '../../../layout';
import { formatBytes } from '../../../lib/bytes';
import {
  addRisuAssetsFromDialog,
  deleteRisuAssets,
  ensureRisuFullImage,
  ensureRisuThumb,
  renameRisuAsset,
  saveRisuLorebook,
  sendRisuAssetsToAid,
  sendRisuAssetToAid,
  sendRisuAssetToInpaint,
  setRisuAssetAsPortrait,
  useRisuStore,
} from '../../../risuStore';
import {
  currentProject,
  readUiState,
  RESULT_GRID_COLUMN_CHOICES,
  saveUiState,
  toast,
} from '../../../store';
import { isTypingTarget, useShortcut } from '../../../useShortcut';
import { RisuPackScenesDialog } from '../RisuPackScenesDialog';

type AssetViewMode = 'grid' | 'single' | 'compare';
type AssetGridColumns = (typeof RESULT_GRID_COLUMN_CHOICES)[number];

const COLUMNS_KEY = 'risu-asset-grid-columns';
const PHONE_COLUMNS: readonly AssetGridColumns[] = [2, 3];

function readAssetColumns(): AssetGridColumns {
  return readUiState<AssetGridColumns>(
    COLUMNS_KEY,
    (raw) => {
      const n = Number(raw);
      return (RESULT_GRID_COLUMN_CHOICES as readonly number[]).includes(n)
        ? (n as AssetGridColumns)
        : 4;
    },
    4,
  );
}

function assetMetaLabel(asset: RisuAssetInfo): string {
  return `${asset.ext.toUpperCase()}${asset.byteSize > 0 ? ` · ${formatBytes(asset.byteSize)}` : ''}`;
}

function RisuAssetThumbImage({
  asset,
  onNaturalAspect,
}: {
  asset: RisuAssetInfo;
  onNaturalAspect?: (ratio: number) => void;
}) {
  const thumb = useRisuStore((state) => state.thumbs[asset.id]);
  useEffect(() => {
    if (asset.isImage) void ensureRisuThumb(asset.id);
  }, [asset.id, asset.isImage]);

  if (!thumb) {
    return <span className="risu-tile-placeholder">{asset.ext.toUpperCase()}</span>;
  }
  return (
    <img
      src={thumb}
      alt={asset.name}
      loading="lazy"
      decoding="async"
      draggable={false}
      onLoad={(event) => {
        if (!onNaturalAspect) return;
        const { naturalWidth, naturalHeight } = event.currentTarget;
        if (naturalWidth > 0 && naturalHeight > 0) {
          onNaturalAspect(naturalWidth / naturalHeight);
        }
      }}
    />
  );
}

function AssetNameField({
  asset,
  inputRef,
}: {
  asset: RisuAssetInfo;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const [value, setValue] = useState(asset.name);

  const commit = () => {
    const trimmed = value.trim();
    if (!trimmed) {
      setValue(asset.name);
      return;
    }
    if (trimmed !== asset.name) void renameRisuAsset(asset.id, trimmed);
  };

  return (
    <input
      ref={inputRef}
      type="text"
      className="risu-asset-name-input"
      value={value}
      aria-label="선택한 에셋 이름"
      title="에셋 이름 바꾸기 (F2)"
      onChange={(event) => setValue(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setValue(asset.name);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

export function RisuAssetsEditor({ summary }: { summary: RisuCardSummary }) {
  const isPhone = useLayout((state) => state.widthClass === 'phone');
  const filmstripCollapsed = useLayout((state) => state.filmstripCollapsed);
  const thumbs = useRisuStore((state) => state.thumbs);
  const fullImages = useRisuStore((state) => state.fullImages);

  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<AssetViewMode>('grid');
  const [columns, setColumnsState] = useState<AssetGridColumns>(readAssetColumns);
  const [selectedId, setSelectedId] = useState<string>();
  const [aspectRatio, setAspectRatio] = useState<string>('832 / 1216');
  const [compareTargetId, setCompareTargetId] = useState<string>();
  const [comparePinnedId, setComparePinnedId] = useState<string>();
  const [compareSwapped, setCompareSwapped] = useState(false);

  const nameInputRef = useRef<HTMLInputElement>(null);
  const filmstripRef = useRef<HTMLDivElement>(null);

  const imageAssets = useMemo(
    () => summary.assets.filter((item) => item.isImage),
    [summary.assets],
  );
  const filtering = Boolean(query.trim());
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return imageAssets;
    return imageAssets.filter((item) => `${item.name} ${item.ext}`.toLowerCase().includes(q));
  }, [imageAssets, query]);

  const visibleIds = useMemo(() => filtered.map((item) => item.id), [filtered]);
  const selected = useMemo(
    () => filtered.find((item) => item.id === selectedId) ?? filtered[0],
    [filtered, selectedId],
  );
  const activeId = selected?.id;

  const effectiveColumns: AssetGridColumns = isPhone && columns > 3 ? 3 : columns;
  const columnChoices = isPhone ? PHONE_COLUMNS : RESULT_GRID_COLUMN_CHOICES;

  const setColumns = (next: AssetGridColumns) => {
    setColumnsState(next);
    saveUiState(COLUMNS_KEY, String(next));
  };

  const confirmSetPortrait = async (asset: RisuAssetInfo) => {
    if (asset.id === summary.portraitAssetId) return;
    if (summary.portraitAssetId) {
      const ok = await confirmDialog({
        title: '캐릭터 아이콘 변경',
        message: <p>캐릭터 아이콘을 「{asset.name}」으로 바꾸시겠습니까?</p>,
        confirmLabel: '변경',
      });
      if (!ok) return;
    }
    await setRisuAssetAsPortrait(asset.id);
  };

  const confirmDeleteMany = async (ids: string[], clearAfter = false): Promise<boolean> => {
    if (!ids.length) return false;
    const targets = imageAssets.filter((item) => ids.includes(item.id));
    if (!targets.length) return false;
    const includesPortrait = Boolean(
      summary.portraitAssetId && ids.includes(summary.portraitAssetId),
    );
    const ok = await confirmDialog({
      title: targets.length === 1 ? '에셋 삭제' : `에셋 ${targets.length}개 삭제`,
      message: (
        <>
          <p>
            {targets.length === 1
              ? `「${targets[0].name}」 에셋을 카드에서 삭제하시겠습니까?`
              : `선택한 에셋 ${targets.length}개를 카드에서 삭제하시겠습니까?`}
          </p>
          {includesPortrait && (
            <p className="hint">현재 캐릭터 아이콘으로 지정된 이미지가 포함되어 있습니다.</p>
          )}
          <p className="hint">삭제한 에셋은 되돌릴 수 없습니다.</p>
        </>
      ),
      confirmLabel: '삭제',
      danger: true,
    });
    if (!ok) return false;
    if (activeId && ids.includes(activeId)) {
      const removed = new Set(ids);
      const idx = filtered.findIndex((item) => item.id === activeId);
      const next =
        filtered.slice(idx + 1).find((item) => !removed.has(item.id)) ??
        filtered
          .slice(0, idx)
          .reverse()
          .find((item) => !removed.has(item.id));
      setSelectedId(next?.id);
    }
    await deleteRisuAssets(ids);
    if (clearAfter) selection.clear();
    return true;
  };

  const selection = useBoxSelection<HTMLDivElement>(
    visibleIds,
    (ids) => void confirmDeleteMany(ids, true),
    {
      selectAllKey: () => visibleIds,
      allowOnItems: true,
    },
  );

  const canCompare = filtered.length >= 2;
  const effectiveMode: AssetViewMode = !filtered.length
    ? 'grid'
    : mode === 'compare' && !canCompare
      ? 'single'
      : mode;

  // 비교 대상 결정: 고정 기준 → 사용자가 고른 대상 → 대표 아이콘(다른 에셋일 때) → 이웃 에셋.
  const comparePartner = useMemo(() => {
    if (!selected || filtered.length < 2) return undefined;
    const byId = (id?: string) =>
      id && id !== selected.id ? filtered.find((item) => item.id === id) : undefined;
    const idx = filtered.findIndex((item) => item.id === selected.id);
    return (
      byId(comparePinnedId) ??
      byId(compareTargetId) ??
      byId(summary.portraitAssetId) ??
      filtered[idx + 1] ??
      filtered[idx - 1]
    );
  }, [comparePinnedId, compareTargetId, filtered, selected, summary.portraitAssetId]);

  const compareTargetOptions = useMemo(
    () =>
      filtered
        .filter((item) => item.id !== selected?.id)
        .map((item) => ({
          value: item.id,
          label: `${item.id === summary.portraitAssetId ? '★ ' : ''}${item.name}`,
        })),
    [filtered, selected?.id, summary.portraitAssetId],
  );

  // 한 장씩 보기·비교 보기에서는 현재 이미지와 앞뒤 이웃 원본을 미리 로드한다.
  useEffect(() => {
    if (effectiveMode === 'grid' || !selected) return;
    void ensureRisuFullImage(selected.id);
    const idx = filtered.findIndex((item) => item.id === selected.id);
    if (filtered[idx + 1]) void ensureRisuFullImage(filtered[idx + 1].id);
    if (filtered[idx - 1]) void ensureRisuFullImage(filtered[idx - 1].id);
  }, [effectiveMode, filtered, selected]);

  useEffect(() => {
    if (effectiveMode !== 'compare' || !comparePartner) return;
    void ensureRisuFullImage(comparePartner.id);
  }, [comparePartner, effectiveMode]);

  // 선택된 항목이 모아 보기·필름스트립에서 가려지지 않게 따라간다.
  const gridRef = selection.containerProps.ref;
  useEffect(() => {
    if (!activeId) return;
    const escaped = CSS.escape(activeId);
    gridRef.current?.querySelector(`[data-select-id="${escaped}"]`)?.scrollIntoView({
      block: 'nearest',
    });
    filmstripRef.current?.querySelector(`[data-select-id="${escaped}"]`)?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
    });
  }, [activeId, effectiveMode, gridRef]);

  const focusRenameInput = (assetId?: string) => {
    if (assetId && assetId !== activeId) setSelectedId(assetId);
    requestAnimationFrame(() => {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    });
  };

  const openCompareWith = (partnerId?: string) => {
    if (!canCompare) return;
    if (partnerId) {
      setCompareTargetId(partnerId);
      setComparePinnedId(partnerId);
    } else if (selection.selected.size >= 2) {
      const picked = filtered.filter((item) => selection.selected.has(item.id));
      if (picked.length >= 2) {
        setSelectedId(picked[0].id);
        setCompareTargetId(picked[1].id);
        setComparePinnedId(picked[1].id);
      }
    }
    setMode('compare');
  };

  useShortcut(
    'Ctrl+Shift+I',
    () => selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id))),
    visibleIds.length > 0,
  );

  // 씬 상세 · 자유 생성과 같은 키보드 탐색(←/→/↑/↓/Home/End/Enter/Esc/G/C/F/F2/F6/Del).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTypingTarget(event.target)) return;
      if (document.querySelector('.modal-backdrop')) return;
      const plain = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
      const target = event.target as HTMLElement;
      const position = filtered.findIndex((item) => item.id === activeId);

      if (plain && event.key === 'ArrowRight' && filtered[position + 1]) {
        event.preventDefault();
        setSelectedId(filtered[position + 1].id);
        return;
      }
      if (plain && event.key === 'ArrowLeft' && position > 0) {
        event.preventDefault();
        setSelectedId(filtered[position - 1].id);
        return;
      }
      if (
        plain &&
        effectiveMode === 'grid' &&
        (event.key === 'ArrowDown' || event.key === 'ArrowUp')
      ) {
        const step = event.key === 'ArrowDown' ? effectiveColumns : -effectiveColumns;
        if (position >= 0 && filtered[position + step]) {
          event.preventDefault();
          setSelectedId(filtered[position + step].id);
        }
        return;
      }
      if (plain && event.key === 'Home' && filtered.length) {
        event.preventDefault();
        setSelectedId(filtered[0].id);
        return;
      }
      if (plain && event.key === 'End' && filtered.length) {
        event.preventDefault();
        setSelectedId(filtered[filtered.length - 1].id);
        return;
      }
      if (
        plain &&
        event.key === 'Enter' &&
        effectiveMode === 'grid' &&
        activeId &&
        !target.closest('button:not([data-select-id])')
      ) {
        event.preventDefault();
        setMode('single');
        return;
      }
      if (plain && event.key === 'Escape' && !selection.selected.size) {
        if (effectiveMode === 'compare') {
          event.preventDefault();
          setMode('single');
        } else if (effectiveMode === 'single') {
          event.preventDefault();
          setMode('grid');
        }
        return;
      }
      if (plain && event.code === 'KeyG' && filtered.length) {
        event.preventDefault();
        setMode((cur) => (cur === 'grid' ? 'single' : 'grid'));
        return;
      }
      if (plain && event.code === 'KeyC' && canCompare) {
        event.preventDefault();
        setMode((cur) => (cur === 'compare' ? 'single' : 'compare'));
        return;
      }
      if (plain && event.code === 'KeyF' && selected && selected.id !== summary.portraitAssetId) {
        event.preventDefault();
        void confirmSetPortrait(selected);
        return;
      }
      if (plain && event.key === 'F2' && selected) {
        event.preventDefault();
        focusRenameInput(selected.id);
        return;
      }
      if (plain && event.key === 'F6' && effectiveMode !== 'grid') {
        event.preventDefault();
        toggleFilmstrip();
        return;
      }
      if (plain && event.key === 'Delete' && !selection.selected.size && selected) {
        event.preventDefault();
        void confirmDeleteMany([selected.id]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const onAssetContextMenu = (event: MouseEvent, asset: RisuAssetInfo) => {
    const picked = selection.isSelected(asset.id);
    const targetIds = picked && selection.selected.size > 1 ? [...selection.selected] : [asset.id];
    const multi = targetIds.length > 1;
    const isPortrait = asset.id === summary.portraitAssetId;
    if (!picked) setSelectedId(asset.id);

    showContextMenu(event, [
      ...(multi
        ? [
            ...(canCompare
              ? [
                  {
                    label: '선택한 이미지 비교 보기',
                    accessKey: 'C',
                    onSelect: () => openCompareWith(),
                  },
                ]
              : []),
            {
              label: `선택한 ${targetIds.length}개를 레퍼런스로 추가`,
              accessKey: 'R',
              onSelect: () => void sendRisuAssetsToAid(targetIds, 'characterReferences'),
            },
            {
              label: `선택한 ${targetIds.length}개를 바이브로 추가`,
              accessKey: 'V',
              onSelect: () => void sendRisuAssetsToAid(targetIds, 'vibes'),
            },
          ]
        : [
            ...(effectiveMode === 'grid'
              ? [
                  {
                    label: '한 장씩 보기',
                    accessKey: 'G',
                    hint: 'Enter',
                    onSelect: () => {
                      setSelectedId(asset.id);
                      setMode('single');
                    },
                  },
                ]
              : []),
            ...(canCompare && selected && asset.id !== selected.id
              ? [
                  {
                    label: '현재 이미지와 비교',
                    accessKey: 'C',
                    onSelect: () => openCompareWith(asset.id),
                  },
                ]
              : []),
            ...(!isPortrait
              ? [
                  {
                    label: '캐릭터 아이콘으로 지정',
                    accessKey: 'F',
                    hint: 'F',
                    onSelect: () => void confirmSetPortrait(asset),
                  },
                ]
              : []),
            {
              label: '캐릭터 레퍼런스로 추가',
              accessKey: 'R',
              onSelect: () => void sendRisuAssetToAid(asset.id, 'characterReferences'),
            },
            {
              label: '인페인트로 열기',
              accessKey: 'E',
              onSelect: () => void sendRisuAssetToInpaint(asset.id),
            },
            {
              label: '바이브로 추가',
              accessKey: 'V',
              onSelect: () => void sendRisuAssetToAid(asset.id, 'vibes'),
            },
            {
              label: '이름 바꾸기',
              accessKey: 'M',
              hint: 'F2',
              onSelect: () => focusRenameInput(asset.id),
            },
          ]),
      'divider',
      {
        label: filtering ? '표시된 에셋 모두 선택' : '모두 선택',
        accessKey: 'A',
        hint: 'Ctrl+A',
        disabled: visibleIds.length === 0,
        onSelect: () => selection.selectAll(visibleIds),
      },
      {
        label: '선택 반전',
        accessKey: 'I',
        hint: 'Ctrl+Shift+I',
        disabled: visibleIds.length === 0,
        onSelect: () => selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id))),
      },
      'divider',
      {
        label: multi ? `선택한 ${targetIds.length}개 삭제` : '삭제',
        accessKey: 'D',
        danger: true,
        onSelect: () => void confirmDeleteMany(targetIds, multi),
      },
    ]);
  };

  const copyCbs = () => {
    const snippet = buildRisuCbsSnippet(summary.assets);
    if (!snippet) {
      toast('복사할 이미지 에셋이 없습니다.');
      return;
    }
    void navigator.clipboard.writeText(snippet).then(() => {
      toast('CBS 에셋 목록을 복사했습니다.');
    });
  };

  const addCbsLoreEntry = async () => {
    const snippet = buildRisuCbsSnippet(summary.assets);
    if (!snippet) {
      toast('로어북에 기록할 이미지 에셋이 없습니다.');
      return;
    }
    const previousEntries = summary.loreEntries;
    const existing = previousEntries.find((e) => e.name === '에셋 목록 (NAI RICE)');
    if (existing) {
      const ok = await confirmDialog({
        title: '로어북 에셋 목록 갱신',
        message: (
          <p>
            기존 로어북 항목 「에셋 목록 (NAI RICE)」의 내용을 현재 에셋 목록으로 덮어쓰시겠습니까?
          </p>
        ),
        confirmLabel: '덮어쓰기',
      });
      if (!ok) return;
    }
    const nextEntries = existing
      ? previousEntries.map((e) => (e.uid === existing.uid ? { ...e, content: snippet } : e))
      : [
          ...previousEntries,
          {
            uid: `new:${Date.now()}`,
            name: '에셋 목록 (NAI RICE)',
            keys: [],
            secondaryKeys: [],
            content: snippet,
            enabled: true,
            constant: true,
            selective: false,
            useRegex: false,
            insertionOrder: 100,
          },
        ];
    await saveRisuLorebook(summary.lorebookName, nextEntries);
    toast('로어북에 「에셋 목록 (NAI RICE)」 항목을 반영했습니다.', 'info', {
      label: '실행 취소',
      onClick: () => {
        void saveRisuLorebook(summary.lorebookName, previousEntries).then(() =>
          toast('로어북 변경을 되돌렸습니다.'),
        );
      },
    });
  };

  const openSendMenu = (event: MouseEvent, ids: string[]) => {
    const single = ids.length === 1;
    const targetProject = currentProject();
    const destHint = targetProject ? `작업 "${targetProject.name}"` : '라이브러리';
    showContextMenu(event, [
      {
        label: single
          ? '캐릭터 레퍼런스로 추가'
          : `선택한 ${ids.length}개를 캐릭터 레퍼런스로 추가`,
        hint: destHint,
        accessKey: 'R',
        onSelect: () => void sendRisuAssetsToAid(ids, 'characterReferences'),
      },
      ...(single
        ? [
            {
              label: '인페인트로 열기',
              hint: destHint,
              accessKey: 'E',
              onSelect: () => void sendRisuAssetToInpaint(ids[0]),
            },
          ]
        : []),
      {
        label: single ? '바이브로 추가' : `선택한 ${ids.length}개를 바이브로 추가`,
        hint: destHint,
        accessKey: 'V',
        onSelect: () => void sendRisuAssetsToAid(ids, 'vibes'),
      },
    ]);
  };

  const aspectMeasured = useRef(false);
  const handleFirstAspect = (ratio: number) => {
    if (aspectMeasured.current) return;
    aspectMeasured.current = true;
    const clamped = Math.max(0.62, Math.min(1.6, ratio));
    setAspectRatio(`${Math.round(clamped * 1000)} / 1000`);
  };

  const toCompareSide = (asset: RisuAssetInfo, isPartner: boolean): CompareSide => {
    const isPortrait = asset.id === summary.portraitAssetId;
    return {
      src: fullImages[asset.id] ?? thumbs[asset.id] ?? '',
      label: asset.name,
      meta: assetMetaLabel(asset),
      isFavorite: isPortrait,
      favoriteTitle: isPortrait ? '캐릭터 아이콘' : '캐릭터 아이콘으로 지정',
      onFavorite: isPortrait ? undefined : () => void confirmSetPortrait(asset),
      isPinned: isPartner && comparePinnedId === asset.id,
      onPin: isPartner
        ? () => setComparePinnedId((cur) => (cur === asset.id ? undefined : asset.id))
        : () => {
            setCompareTargetId(asset.id);
            setComparePinnedId(asset.id);
          },
    };
  };

  const compareSides =
    effectiveMode === 'compare' && selected && comparePartner
      ? compareSwapped
        ? { left: toCompareSide(comparePartner, true), right: toCompareSide(selected, false) }
        : { left: toCompareSide(selected, false), right: toCompareSide(comparePartner, true) }
      : undefined;

  const selectedFullSrc = selected ? (fullImages[selected.id] ?? thumbs[selected.id]) : undefined;
  const selectedIsPortrait = Boolean(selected && selected.id === summary.portraitAssetId);

  return (
    <section className="detail-stage risu-assets-stage" aria-label="추가 에셋">
      <div className="result-grid-bar risu-assets-topbar">
        <div className="risu-assets-left-tools">
          <button
            type="button"
            className="accent with-icon"
            onClick={() =>
              void openDialog((close) => (
                <RisuPackScenesDialog
                  hasPortrait={Boolean(summary.portraitAssetId)}
                  close={close}
                />
              ))
            }
          >
            <Icon name="images" size={14} /> 씬 이미지 담기
          </button>
          <button
            type="button"
            className="with-icon"
            onClick={() => void addRisuAssetsFromDialog()}
          >
            <Icon name="plus" size={13} /> 파일 추가
          </button>
          <Menu
            label="CBS ▾"
            align="left"
            items={[
              {
                label: 'CBS 에셋 목록 복사',
                onSelect: copyCbs,
              },
              {
                label: '로어북에 「에셋 목록」 반영',
                onSelect: () => void addCbsLoreEntry(),
              },
            ]}
          />
          <label className="scene-search risu-asset-search">
            <Icon name="search" size={13} />
            <input
              type="search"
              value={query}
              placeholder="에셋 검색…"
              aria-label="추가 에셋 검색"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery('');
                }
              }}
            />
          </label>
        </div>

        <div className="header-spacer" />

        {filtered.length > 0 && (
          <div className="result-grid-controls">
            {effectiveMode === 'grid' && (
              <span className="segmented" role="group" aria-label="한 줄에 보일 이미지 수">
                {columnChoices.map((choice) => (
                  <button
                    key={choice}
                    type="button"
                    className={choice === effectiveColumns ? 'active' : ''}
                    aria-pressed={choice === effectiveColumns}
                    title={`한 줄에 ${choice}장`}
                    onClick={() => setColumns(choice)}
                  >
                    {choice}
                  </button>
                ))}
              </span>
            )}
            {canCompare && (
              <button
                type="button"
                className={`icon-button ${effectiveMode === 'compare' ? 'active' : ''}`}
                title="비교 보기 (C)"
                aria-label="비교 보기"
                aria-pressed={effectiveMode === 'compare'}
                onClick={() => setMode((cur) => (cur === 'compare' ? 'single' : 'compare'))}
              >
                <Icon name="compare" size={16} />
              </button>
            )}
            <button
              type="button"
              className={`icon-button ${effectiveMode === 'grid' ? 'active' : ''}`}
              title={effectiveMode === 'grid' ? '한 장씩 보기 (G)' : '모아 보기 (G)'}
              aria-label={effectiveMode === 'grid' ? '한 장씩 보기' : '모아 보기'}
              aria-pressed={effectiveMode === 'grid'}
              onClick={() => setMode((cur) => (cur === 'grid' ? 'single' : 'grid'))}
            >
              <Icon name="grid" size={16} />
            </button>
          </div>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="stage-image">
          <div className="stage-empty">
            {filtering ? (
              <>
                <p>「{query.trim()}」 검색 결과가 없습니다.</p>
                <button type="button" className="link-button" onClick={() => setQuery('')}>
                  검색 지우기
                </button>
              </>
            ) : (
              <>
                <p>이미지 에셋이 없습니다.</p>
                <div className="stage-empty-actions">
                  <button
                    type="button"
                    className="accent with-icon"
                    onClick={() =>
                      void openDialog((close) => (
                        <RisuPackScenesDialog
                          hasPortrait={Boolean(summary.portraitAssetId)}
                          close={close}
                        />
                      ))
                    }
                  >
                    <Icon name="images" size={14} /> 씬 이미지 담기
                  </button>
                  <button
                    type="button"
                    className="with-icon"
                    onClick={() => void addRisuAssetsFromDialog()}
                  >
                    <Icon name="plus" size={13} /> 파일 추가
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : effectiveMode === 'compare' && compareSides && comparePartner ? (
        <CompareStage
          left={compareSides.left}
          right={compareSides.right}
          targetValue={comparePartner.id}
          targetOptions={compareTargetOptions}
          onTargetChange={(value) => {
            setCompareTargetId(value);
            if (comparePinnedId) setComparePinnedId(value);
          }}
          pinned={Boolean(comparePinnedId)}
          onTogglePin={() => setComparePinnedId((cur) => (cur ? undefined : comparePartner.id))}
          pinnedFavorite={Boolean(
            summary.portraitAssetId && comparePinnedId === summary.portraitAssetId,
          )}
          favoritePinTitle="캐릭터 아이콘으로 고정"
          onPinFavorite={
            summary.portraitAssetId && summary.portraitAssetId !== selected?.id
              ? () => {
                  const portraitId = summary.portraitAssetId!;
                  setCompareTargetId(portraitId);
                  setComparePinnedId((cur) => (cur === portraitId ? undefined : portraitId));
                }
              : undefined
          }
          onSwap={() => setCompareSwapped((cur) => !cur)}
          onClose={() => setMode('single')}
          onGrid={() => setMode('grid')}
          filmstrip={filtered.length > 0}
        />
      ) : effectiveMode === 'grid' ? (
        <div
          className="result-grid risu-asset-result-grid selectable"
          role="listbox"
          aria-label="추가 에셋"
          aria-multiselectable
          style={
            {
              '--result-columns': effectiveColumns,
              '--result-aspect': aspectRatio,
            } as CSSProperties
          }
          {...selection.containerProps}
        >
          {filtered.map((asset, index) => {
            const isSelected = asset.id === activeId;
            const isPicked = selection.isSelected(asset.id);
            const isPortrait = asset.id === summary.portraitAssetId;
            return (
              <button
                key={asset.id}
                type="button"
                role="option"
                data-select-id={asset.id}
                aria-selected={isSelected}
                className={`${isSelected ? 'selected' : ''} ${isPicked ? 'picked' : ''}`}
                title={`${asset.name} · ${assetMetaLabel(asset)}`}
                onClick={(event) => {
                  if (selection.clickItem(event, asset.id)) return;
                  setSelectedId(asset.id);
                }}
                onDoubleClick={() => {
                  setSelectedId(asset.id);
                  setMode('single');
                }}
                onContextMenu={(event) => onAssetContextMenu(event, asset)}
              >
                <RisuAssetThumbImage
                  asset={asset}
                  onNaturalAspect={index === 0 ? handleFirstAspect : undefined}
                />
                {(asset.source === 'added' || asset.source === 'replaced') && (
                  <span className="risu-tile-badges">
                    {asset.source === 'added' && <span className="pill">추가</span>}
                    {asset.source === 'replaced' && <span className="pill warn">교체</span>}
                  </span>
                )}
                {isPortrait && (
                  <span className="card-favorite" title="캐릭터 아이콘">
                    ★
                  </span>
                )}
                <span className="risu-tile-caption">{asset.name}</span>
              </button>
            );
          })}
          {selection.boxElement}
        </div>
      ) : (
        <ImageStage
          src={selectedFullSrc}
          alt={selected?.name}
          filmstrip={filtered.length > 0}
          onGrid={() => setMode('grid')}
          onCompare={canCompare ? () => setMode('compare') : undefined}
          onContextMenu={selected ? (event) => onAssetContextMenu(event, selected) : undefined}
        />
      )}

      {selected && (
        <div className="result-bar risu-asset-bar" role="toolbar" aria-label="선택한 에셋">
          <AssetNameField
            key={`${selected.id}:${selected.name}`}
            asset={selected}
            inputRef={nameInputRef}
          />
          <small className="risu-asset-bar-meta">{assetMetaLabel(selected)}</small>
          <span className="zone-divider" />
          <button
            type="button"
            className={`with-icon ${selectedIsPortrait ? 'active' : ''}`}
            disabled={selectedIsPortrait}
            title={selectedIsPortrait ? '현재 캐릭터 아이콘' : '캐릭터 아이콘으로 지정 (F)'}
            onClick={() => void confirmSetPortrait(selected)}
          >
            <Icon name="star" size={14} className={selectedIsPortrait ? 'filled' : ''} />
            <span className="result-label">아이콘</span>
          </button>
          <button
            type="button"
            className="with-icon"
            title="레퍼런스 · 인페인트 · 바이브로 보내기"
            aria-haspopup="menu"
            onClick={(event) => openSendMenu(event, [selected.id])}
          >
            <Icon name="i2i" size={14} />
            <span className="result-label">보내기 ▾</span>
          </button>
          <span className="header-spacer" />
          <button
            type="button"
            className="with-icon danger-quiet"
            title="에셋 삭제 (Delete)"
            onClick={() => void confirmDeleteMany([selected.id])}
          >
            <Icon name="trash" size={14} />
            <span className="result-label">삭제</span>
          </button>
        </div>
      )}

      {filtered.length > 0 && effectiveMode !== 'grid' && !filmstripCollapsed && (
        <div
          ref={filmstripRef}
          className="filmstrip selectable"
          role="listbox"
          aria-label="추가 에셋 필름스트립"
          aria-multiselectable
        >
          {filtered.map((asset) => {
            const isSelected = asset.id === activeId;
            const isPicked = selection.isSelected(asset.id);
            const isPortrait = asset.id === summary.portraitAssetId;
            return (
              <button
                key={asset.id}
                type="button"
                role="option"
                data-select-id={asset.id}
                aria-selected={isSelected}
                className={`${isSelected ? 'selected' : ''} ${isPicked ? 'picked' : ''}`}
                title={`${asset.name} · ${assetMetaLabel(asset)}`}
                onClick={(event) => {
                  if (selection.clickItem(event, asset.id)) return;
                  setSelectedId(asset.id);
                }}
                onContextMenu={(event) => onAssetContextMenu(event, asset)}
              >
                <RisuAssetThumbImage asset={asset} />
                {isPortrait && (
                  <span className="card-favorite" title="캐릭터 아이콘">
                    ★
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {filtered.length > 0 && (
        <div className="filmstrip-bar">
          {selection.selected.size > 0 ? (
            <>
              <span>{selection.selected.size}개 선택</span>
              <button
                type="button"
                className="with-icon"
                title="선택한 에셋을 레퍼런스 · 바이브로 보내기"
                aria-haspopup="menu"
                onClick={(event) => openSendMenu(event, [...selection.selected])}
              >
                <Icon name="i2i" size={14} /> 보내기 ▾
              </button>
              <button
                type="button"
                className="with-icon danger-quiet"
                title="선택한 에셋 삭제"
                onClick={() => void confirmDeleteMany([...selection.selected], true)}
              >
                <Icon name="trash" size={14} /> 삭제
              </button>
              <button
                type="button"
                className="link-button"
                title="선택 반전 (Ctrl+Shift+I)"
                onClick={() =>
                  selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id)))
                }
              >
                선택 반전
              </button>
              <button
                type="button"
                className="link-button"
                title="선택 해제 (Esc)"
                onClick={selection.clear}
              >
                선택 해제
              </button>
            </>
          ) : (
            <span className="hint">
              {filtering
                ? `표시 ${filtered.length}/${imageAssets.length}개`
                : `추가 에셋 ${imageAssets.length}개`}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
