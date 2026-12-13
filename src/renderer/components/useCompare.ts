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
  type CompareChoice,
} from './compareTarget';

function recordSide(
  projectId: string,
  record: GenerationSummary,
  index: number,
  options?: {
    isFavorite?: boolean;
    onFavorite?: () => void;
  },
): CompareSide {
  const combo = record.comboName ? ` · ${record.comboName}` : '';
  return {
    src: projectMedia(projectId, record.file),
    label: `#${index + 1}${combo}`,
    meta: `${modelShortLabel(record.model)} · ${record.width}×${record.height} · seed ${record.seed}`,
    isFavorite: options?.isFavorite,
    onFavorite: options?.onFavorite,
  };
}

export function useCompare(options: {
  projectId: string;
  selected?: GenerationSummary;
  records: GenerationSummary[];
  pickedIds: ReadonlySet<string>;
  favoriteId?: string;
  referenceSrc?: string;
  referenceLabel?: string;
  enabled: boolean;
  onEnter?: () => void;
  isFavorite?: (record: GenerationSummary) => boolean;
  onToggleFavorite?: (record: GenerationSummary) => void;
}) {
  const { projectId, selected, records, pickedIds, favoriteId, referenceSrc, enabled, onEnter } =
    options;
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState<CompareChoice>();
  const hasReference = Boolean(referenceSrc);
  const available = canCompareImages(records.length, hasReference);

  const partnerChoice = useMemo(
    () =>
      selected && available
        ? resolveComparePartner({
            selected,
            records,
            pickedIds,
            favoriteId,
            manual,
            hasReference,
          })
        : null,
    [available, favoriteId, hasReference, manual, pickedIds, records, selected],
  );

  const active = open && enabled && Boolean(selected) && Boolean(partnerChoice);

  const toggle = useCallback(() => {
    if (!available) return;
    setOpen((current) => {
      const next = !current;
      if (next) onEnter?.();
      return next;
    });
  }, [available, onEnter]);

  const close = useCallback(() => setOpen(false), []);

  const compareWith = useCallback(
    (choice: CompareChoice) => {
      setManual(choice);
      setOpen(true);
      onEnter?.();
    },
    [onEnter],
  );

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
    () => (selected ? compareTargetOptions({ selected, records, favoriteId, hasReference }) : []),
    [favoriteId, hasReference, records, selected],
  );

  const leftSide = useMemo(() => {
    if (!selected) return undefined;
    const index = records.findIndex((item) => item.id === selected.id);
    return recordSide(projectId, selected, Math.max(0, index), {
      isFavorite: options.isFavorite?.(selected),
      onFavorite: options.onToggleFavorite ? () => options.onToggleFavorite?.(selected) : undefined,
    });
  }, [options, projectId, records, selected]);

  const rightSide = useMemo((): CompareSide | undefined => {
    if (!partnerChoice) return undefined;
    if (partnerChoice.kind === 'reference' && referenceSrc) {
      return { src: referenceSrc, label: options.referenceLabel ?? '인페인트 참고 이미지' };
    }
    if (partnerChoice.kind === 'record') {
      const index = records.findIndex((item) => item.id === partnerChoice.id);
      const partner = records[index];
      if (!partner) return undefined;
      return recordSide(projectId, partner, index, {
        isFavorite: options.isFavorite?.(partner),
        onFavorite: options.onToggleFavorite
          ? () => options.onToggleFavorite?.(partner)
          : undefined,
      });
    }
    return undefined;
  }, [options, partnerChoice, projectId, records, referenceSrc]);

  return {
    available,
    active,
    toggle,
    close,
    compareWith,
    left: leftSide,
    right: rightSide,
    targetValue: partnerChoice ? encodeCompareChoice(partnerChoice) : '',
    targetOptions,
    onTargetChange: (value: string) => {
      const decoded = decodeCompareChoice(value);
      if (decoded) setManual(decoded);
    },
  };
}
