import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GenerationSummary } from '../../core/domain/types';
import { patchItem, updateEmotion } from '../../core/model/mutations';
import { DEFAULT_GENERATION_SETTINGS } from '../../core/model/defaults';
import { moodLabel, sceneMood, suggestMood } from '../../core/providers/NaiAugment';
import { estimateJobAnlas } from '../../core/providers/NaiCost';
import { directorToolSize, runDirectorTool } from '../actions';
import { matchesScene } from '../sceneSearch';
import { projectMedia, updateLibrary, useLibrary, useStore } from '../store';
import { isTypingTarget } from '../useShortcut';
import { Modal } from './Dialogs';
import { Icon } from './Icon';
import { MoodSelect, StrengthSelect } from './MoodFields';
import { PromptTextarea } from './PromptTextarea';
import { NumberField, Toggle } from './ui';
import { rangeBetween } from './useBoxSelection';

type Row = { checked: boolean; mood: string; defry: number };

const FREE_PIXELS = 1024 * 1024;

/** 대표 이미지 한 장에 씬마다 표정을 적용한다. 고른 표정·강도는 씬 모음에 저장된다. */
export function SceneSetDialog(props: {
  projectId: string;
  record: GenerationSummary;
  close: () => void;
}) {
  const library = useLibrary();
  const token = useStore((state) => state.token);
  const project = library.projects.find((item) => item.id === props.projectId);
  const set = library.emotionSets.find((item) => item.id === project?.emotionSetId);
  const emotions = useMemo(() => set?.emotions ?? [], [set]);
  const excluded = new Set(project?.excludedEmotionIds ?? []);
  const [rows, setRows] = useState<Record<string, Row>>(() =>
    Object.fromEntries(
      emotions.map((emotion) => {
        const mood = sceneMood(emotion) ?? '';
        return [
          emotion.id,
          {
            checked:
              Boolean(mood) && emotion.id !== props.record.emotionId && !excluded.has(emotion.id),
            mood,
            defry: emotion.augmentDefry ?? 0,
          },
        ];
      }),
    ),
  );
  const [query, setQuery] = useState('');
  const [toolPrompt, setToolPrompt] = useState('');
  const [shrink, setShrink] = useState(true);
  const [count, setCount] = useState(1);
  const bodyRef = useRef<HTMLDivElement>(null);
  const checkAnchor = useRef<string>(undefined);

  const patchRow = (id: string, value: Partial<Row>) =>
    setRows((current) => ({ ...current, [id]: { ...current[id], ...value } }));

  const visible = useMemo(
    () => (query.trim() ? emotions.filter((emotion) => matchesScene(emotion, query)) : emotions),
    [emotions, query],
  );
  const visibleIds = useMemo(() => visible.map((emotion) => emotion.id), [visible]);
  const checkableVisible = visible.filter((emotion) => Boolean(rows[emotion.id]?.mood));
  const visibleChecked = checkableVisible.filter((emotion) => rows[emotion.id]?.checked).length;
  const allChecked = checkableVisible.length > 0 && visibleChecked === checkableVisible.length;
  const someChecked = visibleChecked > 0 && visibleChecked < checkableVisible.length;

  const setVisibleChecked = useCallback(
    (checked: boolean) => {
      const ids = new Set(visibleIds);
      setRows((current) =>
        Object.fromEntries(
          Object.entries(current).map(([id, row]) => [
            id,
            ids.has(id) && row.mood ? { ...row, checked } : row,
          ]),
        ),
      );
    },
    [visibleIds],
  );

  const invertVisible = useCallback(() => {
    const ids = new Set(visibleIds);
    setRows((current) =>
      Object.fromEntries(
        Object.entries(current).map(([id, row]) => [
          id,
          ids.has(id) && row.mood ? { ...row, checked: !row.checked } : row,
        ]),
      ),
    );
  }, [visibleIds]);

  const toggleRowCheck = (id: string, checked: boolean, range: boolean) => {
    const ids = new Set((range && rangeBetween(visibleIds, checkAnchor.current, id)) || [id]);
    checkAnchor.current = id;
    setRows((current) =>
      Object.fromEntries(
        Object.entries(current).map(([key, row]) => [
          key,
          ids.has(key) && row.mood ? { ...row, checked } : row,
        ]),
      ),
    );
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isTypingTarget(event.target)) return;
      const top = [...document.querySelectorAll('.modal-backdrop')].at(-1);
      if (!top || !bodyRef.current || !top.contains(bodyRef.current)) return;
      const ctrl = event.ctrlKey && !event.altKey && !event.metaKey;
      const key = event.key.toLowerCase();
      if (ctrl && !event.shiftKey && key === 'a') {
        event.preventDefault();
        setVisibleChecked(true);
      } else if (ctrl && !event.shiftKey && key === 'd') {
        event.preventDefault();
        setVisibleChecked(false);
      } else if (ctrl && event.shiftKey && key === 'i') {
        event.preventDefault();
        invertVisible();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [invertVisible, setVisibleChecked]);

  const targets = emotions.filter((emotion) => rows[emotion.id]?.checked && rows[emotion.id].mood);
  const oversized = props.record.width * props.record.height > FREE_PIXELS;
  const size = directorToolSize(props.record, shrink);
  const estimate =
    targets.length *
    count *
    estimateJobAnlas(
      {
        kind: 'augment',
        tool: 'emotion',
        settings: DEFAULT_GENERATION_SETTINGS,
        canvasWidth: size.width,
        canvasHeight: size.height,
      },
      token,
    );

  const submit = () => {
    if (!set) return;
    updateLibrary((current) =>
      patchItem(current, 'emotionSets', set.id, (item) =>
        targets.reduce(
          (next, emotion) =>
            updateEmotion(next, emotion.id, {
              augmentMood:
                rows[emotion.id].mood === suggestMood(emotion.name) && !emotion.augmentMood
                  ? undefined
                  : rows[emotion.id].mood,
              augmentDefry: rows[emotion.id].defry || undefined,
            }),
          item,
        ),
      ),
    );
    props.close();
    void runDirectorTool(
      props.projectId,
      [
        {
          record: props.record,
          targets: targets.map((emotion) => ({
            emotionId: emotion.id,
            emotionName: emotion.name,
            emotionPrompt: emotion.prompt,
            emotionNegative: emotion.negative,
            mood: rows[emotion.id].mood,
            defry: rows[emotion.id].defry,
          })),
        },
      ],
      { tool: 'emotion', mood: 'neutral', toolPrompt, defry: 0, shrink, count },
    );
  };

  return (
    <Modal
      title="이 이미지로 씬 표정 만들기"
      onClose={props.close}
      wide
      footer={
        <>
          <span
            className={`hint ${estimate ? 'cost-warn' : ''}`}
            title="Emotion 툴은 무료 면적 안에서 Anlas가 들지 않습니다. 예상값이며 실제 차감량과 다를 수 있습니다."
          >
            {estimate ? `예상 약 ${estimate.toLocaleString()} Anlas` : '예상 0 Anlas'}
          </span>
          <button onClick={props.close}>취소</button>
          <button className="accent" disabled={!targets.length} onClick={submit}>
            {targets.length}개 씬 × {count}장 만들기
          </button>
        </>
      }
    >
      <div className="scene-set" ref={bodyRef}>
        <figure className="scene-set-source">
          <img
            src={projectMedia(props.projectId, props.record.thumbFile ?? props.record.file)}
            alt=""
          />
          <figcaption>
            {props.record.emotionName} · {props.record.width}×{props.record.height}
          </figcaption>
        </figure>
        <div className="scene-set-body">
          <div className="export-pick-bar scene-set-bar">
            <span className="export-pick-count">
              선택 <b>{targets.length}</b>/{emotions.length}
            </span>
            <button
              type="button"
              className="with-icon"
              title="모두 선택 (Ctrl+A)"
              disabled={!checkableVisible.length || allChecked}
              onClick={() => setVisibleChecked(true)}
            >
              <Icon name="check-square" size={14} /> 모두 선택
            </button>
            <button
              type="button"
              className="with-icon"
              title="모두 해제 (Ctrl+D)"
              disabled={visibleChecked === 0}
              onClick={() => setVisibleChecked(false)}
            >
              <Icon name="square" size={14} /> 모두 해제
            </button>
            <button
              type="button"
              title="선택 반전 (Ctrl+Shift+I)"
              disabled={!checkableVisible.length}
              onClick={invertVisible}
            >
              선택 반전
            </button>
            {emotions.length > 1 && (
              <div className="export-pick-search">
                <Icon name="search" size={13} />
                <input
                  type="search"
                  value={query}
                  placeholder="씬 검색"
                  aria-label="씬 검색"
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.preventDefault();
                    else if (event.key === 'Escape' && query) {
                      event.preventDefault();
                      event.stopPropagation();
                      setQuery('');
                    }
                  }}
                />
              </div>
            )}
          </div>
          <div className="mood-table">
            <div className="mood-table-row head">
              <input
                type="checkbox"
                checked={allChecked}
                disabled={!checkableVisible.length}
                ref={(node) => {
                  if (node) node.indeterminate = someChecked;
                }}
                aria-label="모두 선택"
                onChange={() => setVisibleChecked(!allChecked)}
              />
              <span>씬</span>
              <span>표정</span>
              <span>강도</span>
            </div>
            {visible.map((emotion) => {
              const row = rows[emotion.id];
              const suggested = suggestMood(emotion.name);
              return (
                <div className="mood-table-row" key={emotion.id}>
                  <input
                    type="checkbox"
                    checked={row.checked}
                    disabled={!row.mood}
                    onChange={(event) =>
                      toggleRowCheck(
                        emotion.id,
                        event.target.checked,
                        (event.nativeEvent as Partial<PointerEvent>).shiftKey === true,
                      )
                    }
                  />
                  <span className="mood-scene">
                    {emotion.name || '(이름 없음)'}
                    {emotion.id === props.record.emotionId && <em> · 이 이미지의 씬</em>}
                  </span>
                  <MoodSelect
                    value={row.mood}
                    label={`${emotion.name} 표정`}
                    emptyLabel={suggested ? `추천: ${moodLabel(suggested)}` : '표정 선택'}
                    onChange={(mood) =>
                      patchRow(emotion.id, {
                        mood: mood || suggested || '',
                        checked: Boolean(mood || suggested),
                      })
                    }
                  />
                  <StrengthSelect
                    value={row.defry}
                    label={`${emotion.name} 강도`}
                    onChange={(defry) => patchRow(emotion.id, { defry })}
                  />
                </div>
              );
            })}
            {!visible.length && query.trim() && (
              <p className="hint export-pick-empty">
                「{query.trim()}」 검색 결과가 없습니다.{' '}
                <button type="button" className="link-button" onClick={() => setQuery('')}>
                  검색 지우기
                </button>
              </p>
            )}
          </div>
          <div className="scene-set-options">
            <label className="prompt-field director-prompt">
              <span>프롬프트 (선택, 모든 씬에 붙음)</span>
              <PromptTextarea
                rows={2}
                value={toolPrompt}
                placeholder="예: blush"
                onChange={setToolPrompt}
              />
            </label>
            <NumberField
              label="씬마다 장수"
              value={count}
              min={1}
              max={4}
              integer
              onChange={setCount}
            />
          </div>
          {oversized && (
            <Toggle
              label="비율을 유지해 무료 면적(1024×1024) 안으로 축소"
              checked={shrink}
              onChange={setShrink}
            />
          )}
        </div>
      </div>
    </Modal>
  );
}
