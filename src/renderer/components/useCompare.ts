import { useCallback, useEffect, useMemo, useState } from 'react';
import type { GenerationSummary } from '../../core/domain/types';
import { modelShortLabel } from '../../core/providers/NaiModels';
import { projectMedia } from '../store';
import { isTypingTarget } from '../useShortcut';
import type { CompareSide } from './CompareStage';
import {
  canCompareImages,
  compareTargetOptions,
  decodeCompareChoice,
  encodeCompareChoice,
  resolveComparePartner,
  sameCompareChoice,
  type CompareChoice,
} from './compareTarget';

type PinSide = 'left' | 'right';

function recordSide(
  projectId: string,
  record: GenerationSummary,
  index: number,
  options?: {
    showCombo?: boolean;
    isFavorite?: boolean;
    favoriteTitle?: string;
    onFavorite?: () => void;
    isPinned?: boolean;
    onPin?: () => void;
  },
): CompareSide {
  const combo = options?.showCombo && record.comboName ? ` · ${record.comboName}` : '';
  return {
    src: projectMedia(projectId, record.file),
    label: `#${index + 1}${combo}`,
    meta: `${modelShortLabel(record.model)} · ${record.width}×${record.height} · seed ${record.seed}`,
    isFavorite: options?.isFavorite,
    favoriteTitle: options?.favoriteTitle,
    onFavorite: options?.onFavorite,
    isPinned: options?.isPinned,
    onPin: options?.onPin,
  };
}

export function useCompare(options: {
  projectId: string;
  scopeKey: string;
  selected?: GenerationSummary;
  records: GenerationSummary[];
  pickedIds: ReadonlySet<string>;
  favoriteId?: string;
  favoriteIds?: ReadonlySet<string>;
  favoriteLabel?: string;
  referenceSrc?: string;
  referenceLabel?: string;
  enabled: boolean;
  onEnter?: () => void;
  onSelectRecord?: (id: string) => void;
  isFavorite?: (record: GenerationSummary) => boolean;
  onToggleFavorite?: (record: GenerationSummary) => void;
}) {
  const {
    projectId,
    scopeKey,
    selected,
    records,
    pickedIds,
    favoriteId,
    favoriteIds,
    favoriteLabel = '대표',
    referenceSrc,
    referenceLabel,
    enabled,
    onEnter,
    onSelectRecord,
    isFavorite,
    onToggleFavorite,
  } = options;
  const [open, setOpen] = useState(false);
  const [pinState, setPinState] = useState<{
    scope: string;
    choice: CompareChoice;
    side: PinSide;
  }>();
  const [unpinnedSwapped, setUnpinnedSwapped] = useState(false);
  const hasReference = Boolean(referenceSrc);
  const available = canCompareImages(records.length, hasReference);

  // 지워졌거나 다른 씬의 고정 대상은 자동으로 무시한다.
  const activePin = useMemo(() => {
    if (!pinState || pinState.scope !== scopeKey) return undefined;
    if (pinState.choice.kind === 'reference') return hasReference ? pinState : undefined;
    const pinnedId = pinState.choice.id;
    return records.some((record) => record.id === pinnedId) ? pinState : undefined;
  }, [hasReference, pinState, records, scopeKey]);

  const pinned = activePin?.choice;
  const pinSide: PinSide = activePin?.side ?? 'right';

  // 고정된 이미지와 필름 스트립 선택이 같아지면, 고정은 유지한 채 반대편에 인접 결과를 보여 준다.
  const browseRecord = useMemo(() => {
    if (!selected) return undefined;
    if (pinned?.kind === 'record' && pinned.id === selected.id) {
      const index = records.findIndex((record) => record.id === selected.id);
      return records[index + 1] ?? records[index - 1] ?? selected;
    }
    return selected;
  }, [pinned, records, selected]);

  const partnerChoice = useMemo(
    () =>
      browseRecord && available
        ? resolveComparePartner({
            selected: browseRecord,
            records,
            pickedIds,
            favoriteId,
            favoriteIds,
            pinned,
            hasReference,
          })
        : null,
    [available, browseRecord, favoriteId, favoriteIds, hasReference, pickedIds, pinned, records],
  );

  const active = open && enabled && Boolean(browseRecord) && Boolean(partnerChoice);

  const toggle = useCallback(() => {
    if (!available) return;
    setOpen((current) => {
      const next = !current;
      if (next) onEnter?.();
      return next;
    });
  }, [available, onEnter]);

  const close = useCallback(() => setOpen(false), []);
  const openCompare = useCallback(() => {
    setOpen(true);
    onEnter?.();
  }, [onEnter]);

  const pinChoice = useCallback(
    (choice: CompareChoice, side: PinSide, selectOther?: string) => {
      setPinState({ scope: scopeKey, choice, side });
      if (selectOther) onSelectRecord?.(selectOther);
    },
    [onSelectRecord, scopeKey],
  );

  const unpin = useCallback(() => setPinState(undefined), []);

  const compareWith = useCallback(
    (choice: CompareChoice) => {
      setPinState({ scope: scopeKey, choice, side: 'right' });
      setOpen(true);
      onEnter?.();
    },
    [onEnter, scopeKey],
  );

  const pinRecord = useCallback(
    (id: string) => {
      const choice: CompareChoice = { kind: 'record', id };
      let nextSelected: string | undefined;
      if (selected?.id === id) {
        const index = records.findIndex((record) => record.id === id);
        nextSelected = (records[index + 1] ?? records[index - 1])?.id;
      }
      setPinState({ scope: scopeKey, choice, side: 'left' });
      if (nextSelected) onSelectRecord?.(nextSelected);
      setOpen(true);
      onEnter?.();
    },
    [onEnter, onSelectRecord, records, scopeKey, selected?.id],
  );

  const favoriteRecords = useMemo(
    () =>
      records.filter((record) => record.id === favoriteId || Boolean(favoriteIds?.has(record.id))),
    [favoriteId, favoriteIds, records],
  );

  const pinnedFavorite = Boolean(
    pinned?.kind === 'record' && favoriteRecords.some((record) => record.id === pinned.id),
  );

  const pinFavorite = useCallback(() => {
    if (!favoriteRecords.length) return;
    // 이미 즐겨찾기 중 하나가 고정되어 있고 여러 장이면 다음 즐겨찾기로 넘긴다.
    const currentIndex =
      pinned?.kind === 'record'
        ? favoriteRecords.findIndex((record) => record.id === pinned.id)
        : -1;
    if (currentIndex >= 0 && favoriteRecords.length === 1) {
      unpin();
      return;
    }
    const next = favoriteRecords[(currentIndex + 1) % favoriteRecords.length];
    let nextSelected: string | undefined;
    if (selected?.id === next.id) {
      const index = records.findIndex((record) => record.id === next.id);
      nextSelected = (records[index + 1] ?? records[index - 1])?.id;
    }
    pinChoice({ kind: 'record', id: next.id }, activePin?.side ?? 'left', nextSelected);
  }, [activePin?.side, favoriteRecords, pinChoice, pinned, records, selected?.id, unpin]);

  const swap = useCallback(() => {
    if (activePin) {
      setPinState({
        ...activePin,
        side: activePin.side === 'left' ? 'right' : 'left',
      });
    } else {
      setUnpinnedSwapped((value) => !value);
    }
  }, [activePin]);

  useEffect(() => {
    if (!available || !enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.metaKey
      )
        return;
      if (event.key.toLowerCase() !== 'c') return;
      if (isTypingTarget(event.target)) return;
      if (document.querySelector('.modal-backdrop')) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [available, enabled, toggle]);

  const targetOptions = useMemo(
    () =>
      browseRecord
        ? compareTargetOptions({
            selected: browseRecord,
            records,
            favoriteId,
            favoriteIds,
            favoriteLabel,
            hasReference,
            excludeId: browseRecord.id,
          })
        : [],
    [browseRecord, favoriteId, favoriteIds, favoriteLabel, hasReference, records],
  );

  const leftIsPartner = Boolean(activePin ? pinSide === 'left' : unpinnedSwapped);

  const showCombo = useMemo(
    () => new Set(records.map((record) => record.comboKey ?? '')).size > 1,
    [records],
  );

  const buildChoiceSide = useCallback(
    (choice: CompareChoice, side: PinSide, otherChoice: CompareChoice): CompareSide | undefined => {
      const isSidePinned = Boolean(pinned && sameCompareChoice(choice, pinned));
      const handlePin = () => {
        if (isSidePinned) {
          unpin();
          return;
        }
        const selectOther =
          choice.kind === 'record' && choice.id === selected?.id && otherChoice.kind === 'record'
            ? otherChoice.id
            : undefined;
        pinChoice(choice, side, selectOther);
      };

      if (choice.kind === 'reference' && referenceSrc) {
        return {
          src: referenceSrc,
          label: referenceLabel ?? '인페인트 참고 이미지',
          isPinned: isSidePinned,
          onPin: handlePin,
        };
      }
      if (choice.kind === 'record') {
        const index = records.findIndex((item) => item.id === choice.id);
        const record = records[index];
        if (!record) return undefined;
        const favored = isFavorite?.(record);
        return recordSide(projectId, record, index, {
          showCombo,
          isFavorite: favored,
          favoriteTitle: favored ? `${favoriteLabel} 해제` : `${favoriteLabel} 지정`,
          onFavorite: onToggleFavorite ? () => onToggleFavorite(record) : undefined,
          isPinned: isSidePinned,
          onPin: handlePin,
        });
      }
      return undefined;
    },
    [
      favoriteLabel,
      isFavorite,
      onToggleFavorite,
      pinChoice,
      pinned,
      projectId,
      records,
      referenceLabel,
      referenceSrc,
      selected?.id,
      showCombo,
      unpin,
    ],
  );

  const leftSide = useMemo(() => {
    if (!browseRecord || !partnerChoice) return undefined;
    const browseChoice: CompareChoice = { kind: 'record', id: browseRecord.id };
    return leftIsPartner
      ? buildChoiceSide(partnerChoice, 'left', browseChoice)
      : buildChoiceSide(browseChoice, 'left', partnerChoice);
  }, [browseRecord, buildChoiceSide, leftIsPartner, partnerChoice]);

  const rightSide = useMemo(() => {
    if (!browseRecord || !partnerChoice) return undefined;
    const browseChoice: CompareChoice = { kind: 'record', id: browseRecord.id };
    return leftIsPartner
      ? buildChoiceSide(browseChoice, 'right', partnerChoice)
      : buildChoiceSide(partnerChoice, 'right', browseChoice);
  }, [browseRecord, buildChoiceSide, leftIsPartner, partnerChoice]);

  const toggleToolbarPin = useCallback(() => {
    if (pinned) {
      unpin();
    } else if (partnerChoice) {
      pinChoice(partnerChoice, unpinnedSwapped ? 'left' : 'right');
    }
  }, [partnerChoice, pinChoice, pinned, unpin, unpinnedSwapped]);

  return {
    available,
    active,
    toggle,
    open: openCompare,
    close,
    compareWith,
    pinRecord,
    left: leftSide,
    right: rightSide,
    pinned: Boolean(pinned),
    pinnedFavorite,
    favoritePinTitle:
      favoriteRecords.length > 1
        ? `${favoriteLabel} 이미지로 고정 (클릭 시 다음 ${favoriteLabel})`
        : pinnedFavorite
          ? `${favoriteLabel} 고정 해제`
          : `${favoriteLabel} 이미지로 고정`,
    onTogglePin: toggleToolbarPin,
    onPinFavorite: favoriteRecords.length > 0 ? pinFavorite : undefined,
    onSwap: swap,
    targetValue: partnerChoice ? encodeCompareChoice(partnerChoice) : '',
    targetOptions,
    onTargetChange: (value: string) => {
      const decoded = decodeCompareChoice(value);
      if (decoded) pinChoice(decoded, activePin?.side ?? (unpinnedSwapped ? 'left' : 'right'));
    },
  };
}
