import { useEffect, useMemo, useRef, useState } from 'react';
import type { SlotsOpenSignal } from '../../useSceneSlots';
import type { Emotion, EmotionSet } from '../../../core/domain/types';
import {
  comboCount,
  emotionHasText,
  sceneRepeatedTags,
  sceneSummary,
} from '../../../core/model/sceneCombos';
import {
  addEmotion,
  mergeEmotions,
  moveEmotion,
  patchItem,
  removeEmotion,
  updateEmotion,
  withExtraPrompt,
} from '../../../core/model/mutations';
import { Card, Menu } from '../../components/ui';
import { confirmDialog } from '../../components/dialogStack';
import { Icon } from '../../components/Icon';
import { toast, updateLibrary, useLibrary } from '../../store';
import { PromptTextarea } from '../../components/PromptTextarea';
import { ExpandTextButton } from '../../components/TextEditorDialog';
import { SceneSlotsEditor } from '../../components/SceneSlotsEditor';
import { revealRow } from '../../components/revealRow';
import { SceneSearch } from '../../components/SceneSearch';
import { rangeBetween } from '../../components/useBoxSelection';
import { matchesScene } from '../../sceneSearch';
import { useFind } from '../../find';

function EmotionSummary({ emotion, onOpen }: { emotion: Emotion; onOpen: () => void }) {
  const { prompt, extras, combos } = sceneSummary(emotion);
  return (
    <button className="emotion-summary" onClick={onOpen}>
      <span className={prompt ? '' : 'empty'}>{prompt || '프롬프트 없음'}</span>
      {extras > 0 && <small>캐릭터 +{extras}</small>}
      {emotion.negative?.trim() && <small>네거티브</small>}
      {combos > 1 && <small>조합 {combos}</small>}
    </button>
  );
}

function EmotionRow({
  emotion,
  index,
  last,
  picked,
  onPick,
  collapsed,
  opened,
  combos,
  toggle,
  setExtras,
  save,
}: {
  emotion: Emotion;
  index: number;
  last: boolean;
  picked: boolean;
  onPick: (checked: boolean, range: boolean) => void;
  collapsed: boolean;
  opened: number;
  combos?: SlotsOpenSignal;
  toggle: (open?: boolean) => void;
  setExtras: (count: number) => void;
  save: (recipe: (item: EmotionSet) => EmotionSet) => void;
}) {
  const patch = (value: Partial<Omit<Emotion, 'id'>>) =>
    save((item) => updateEmotion(item, emotion.id, value));
  const extras = Math.max(emotion.extraPrompts?.length ?? 0, opened);
  const repeated = useMemo(
    () => (collapsed ? undefined : sceneRepeatedTags(emotion)),
    [collapsed, emotion],
  );
  const removeExtra = async () => {
    const last = extras - 1;
    const ok =
      !emotion.extraPrompts?.[last]?.trim() ||
      (await confirmDialog({
        title: `캐릭터 ${last + 2} 칸 삭제`,
        message: `${emotion.name}의 캐릭터 ${last + 2} 씬 프롬프트를 지웁니다.`,
        confirmLabel: '삭제',
        danger: true,
      }));
    if (!ok) return;
    setExtras(last);
    patch(withExtraPrompt(emotion, last, ''));
  };
  return (
    <div
      className={`piece-row emotion-row ${collapsed ? 'collapsed' : ''} ${picked ? 'picked' : ''}`}
      data-row-id={emotion.id}
    >
      <div className="piece-row-head">
        <input
          type="checkbox"
          className="row-select-check"
          checked={picked}
          aria-label={`${emotion.name || '씬'} 선택`}
          onChange={(event) =>
            onPick(
              event.target.checked,
              (event.nativeEvent as Partial<PointerEvent>).shiftKey === true,
            )
          }
        />
        <button
          className="icon-button emotion-fold"
          aria-expanded={!collapsed}
          title={collapsed ? '펼치기' : '접기'}
          onClick={() => toggle()}
        >
          <Icon name="chevron" size={14} className="section-chevron" />
        </button>
        <span className="row-index">{index + 1}</span>
        <input
          className="emotion-name-input"
          value={emotion.name}
          aria-label="씬 이름"
          onChange={(event) => patch({ name: event.target.value })}
        />
        {collapsed && <EmotionSummary emotion={emotion} onOpen={() => toggle(true)} />}
        <div className="row-actions">
          <button
            className="icon-button"
            title="다음 캐릭터의 씬 프롬프트 칸 추가"
            onClick={() => {
              toggle(true);
              setExtras(extras + 1);
            }}
          >
            ＋
          </button>
          {extras > 0 && (
            <button
              className="icon-button"
              title={`캐릭터 ${extras + 1}의 씬 프롬프트 칸 삭제`}
              onClick={() => void removeExtra()}
            >
              －
            </button>
          )}
          <ExpandTextButton
            title={`${emotion.name || '씬'} 프롬프트`}
            value={emotion.prompt}
            placeholder="씬 프롬프트"
            onApply={(prompt) => patch({ prompt })}
          />
          <button
            className="icon-button"
            disabled={index === 0}
            title="위로"
            onClick={() => save((item) => moveEmotion(item, emotion.id, index - 1))}
          >
            ↑
          </button>
          <button
            className="icon-button"
            disabled={last}
            title="아래로"
            onClick={() => save((item) => moveEmotion(item, emotion.id, index + 1))}
          >
            ↓
          </button>
          <button
            className="icon-button danger"
            title="삭제"
            onClick={() => save((item) => removeEmotion(item, emotion.id))}
          >
            ×
          </button>
        </div>
      </div>
      {!collapsed && (
        <div className="emotion-prompts">
          <PromptTextarea
            rows={3}
            value={emotion.prompt}
            aria-label={`${emotion.name} 프롬프트`}
            placeholder={comboCount(emotion) > 1 ? '씬 프롬프트 · 모든 조합 공통' : '씬 프롬프트'}
            repeated={repeated?.(0)}
            onChange={(prompt) => patch({ prompt })}
          />
          {Array.from({ length: extras }, (_, extra) => (
            <div className="emotion-extra-prompt" key={extra}>
              <span>캐릭터 {extra + 2}</span>
              <PromptTextarea
                rows={2}
                value={emotion.extraPrompts?.[extra] ?? ''}
                aria-label={`${emotion.name} 캐릭터 ${extra + 2} 프롬프트`}
                placeholder="비워 두면 이 캐릭터에는 붙이지 않습니다"
                repeated={repeated?.(extra + 1)}
                onChange={(prompt) => patch(withExtraPrompt(emotion, extra, prompt))}
              />
            </div>
          ))}
          <div className="emotion-extra-prompt negative-field">
            <span>네거티브</span>
            <PromptTextarea
              rows={2}
              value={emotion.negative ?? ''}
              aria-label={`${emotion.name} 씬 네거티브`}
              placeholder="이 씬에서만 뺄 태그"
              onChange={(negative) => patch({ negative: negative || undefined })}
            />
          </div>
          <SceneSlotsEditor
            emotion={emotion}
            names={[]}
            foldable
            openSignal={combos}
            onChange={patch}
          />
        </div>
      )}
    </div>
  );
}

export function EmotionSetEditor({ set }: { set: EmotionSet }) {
  const library = useLibrary();
  const save = (recipe: (item: EmotionSet) => EmotionSet) =>
    updateLibrary((current) => patchItem(current, 'emotionSets', set.id, recipe));
  const others = library.emotionSets.filter((item) => item.id !== set.id);
  // 끝의 빈 칸은 저장하지 않아 화면에서만 센다.
  const [opened, setOpened] = useState<Record<string, number>>({});
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const pickAnchor = useRef<string>(undefined);
  const toggle = (id: string, open = collapsed.has(id)) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (open) next.delete(id);
      else next.add(id);
      return next;
    });
  const visible = set.emotions.filter((emotion) => matchesScene(emotion, query));
  const visibleIds = visible.map((emotion) => emotion.id);
  const validPicked = [...picked].filter((id) => set.emotions.some((emotion) => emotion.id === id));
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
  const removePicked = () => {
    if (!validPicked.length) return;
    const previous = set.emotions;
    const removing = new Set(validPicked);
    save((item) => ({
      ...item,
      emotions: item.emotions.filter((emotion) => !removing.has(emotion.id)),
    }));
    setPicked(new Set());
    toast(`씬 ${validPicked.length}개를 삭제했습니다.`, 'info', {
      label: '실행 취소',
      onClick: () => save((item) => ({ ...item, emotions: previous })),
    });
  };
  // 찾기 결과가 접히거나 씬 검색에 가린 씬을 가리키면 연다.
  const reveal = useFind((state) => state.reveal);
  const revealId =
    reveal === undefined
      ? undefined
      : set.emotions.find((emotion) => emotionHasText(emotion, reveal))?.id;
  const revealHidden = Boolean(revealId) && !visible.some((emotion) => emotion.id === revealId);
  useEffect(() => {
    if (!revealId) return;
    if (revealHidden) setQuery('');
    setCollapsed((current) => {
      if (!current.has(revealId)) return current;
      const next = new Set(current);
      next.delete(revealId);
      return next;
    });
  }, [revealId, revealHidden]);
  const allOpen = visible.every((emotion) => !collapsed.has(emotion.id));
  const [combos, setCombos] = useState<SlotsOpenSignal>();
  const withCombos = visible.filter((emotion) => emotion.slots?.length);
  const toggleCombos = () => {
    const open = !combos?.open;
    setCombos({ open, at: Date.now() });
    if (!open) return;
    setCollapsed((current) => {
      const next = new Set(current);
      for (const emotion of withCombos) next.delete(emotion.id);
      return next;
    });
  };
  const add = () => {
    // 새 씬 이름이 검색어와 맞지 않으면 보이지 않는다.
    setQuery('');
    let id = '';
    save((item) => {
      const next = addEmotion(item);
      id = next.emotions.at(-1)!.id;
      return next;
    });
    revealRow(id);
  };
  return (
    <Card
      sticky
      title={`씬 (${set.emotions.length})`}
      actions={
        <>
          <SceneSearch
            value={query}
            found={visible.length}
            total={set.emotions.length}
            onChange={setQuery}
          />
          <button
            disabled={!visible.length}
            onClick={() =>
              setCollapsed(allOpen ? new Set(visible.map((emotion) => emotion.id)) : new Set())
            }
          >
            {allOpen ? '모두 접기' : '모두 펼치기'}
          </button>
          {withCombos.length > 0 && (
            <button onClick={toggleCombos}>
              {combos?.open ? '조합 모두 접기' : '조합 모두 펼치기'}
            </button>
          )}
          {others.length > 0 && (
            <Menu
              label="다른 모음에서 가져오기"
              items={others.map((other) => ({
                label: `${other.name} (${other.emotions.length})`,
                onSelect: () => {
                  save((item) => mergeEmotions(item, other.emotions));
                  toast(`${other.name}의 씬을 병합했습니다. 같은 이름은 덮어썼습니다.`);
                },
              }))}
            />
          )}
          <button className="accent" onClick={add}>
            ＋ 씬 추가
          </button>
        </>
      }
    >
      <div className="emotion-table">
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
            <button type="button" className="link-button danger" onClick={removePicked}>
              선택 삭제 ({validPicked.length})
            </button>
            <button type="button" className="link-button" onClick={() => setPicked(new Set())}>
              선택 해제
            </button>
          </div>
        )}
        {set.emotions.map(
          (emotion, index) =>
            matchesScene(emotion, query) && (
              <EmotionRow
                key={emotion.id}
                emotion={emotion}
                index={index}
                last={index === set.emotions.length - 1}
                picked={picked.has(emotion.id)}
                onPick={(checked, range) => togglePick(emotion.id, checked, range)}
                collapsed={collapsed.has(emotion.id)}
                opened={opened[emotion.id] ?? 0}
                combos={combos}
                toggle={(open) => toggle(emotion.id, open)}
                setExtras={(count) => setOpened((current) => ({ ...current, [emotion.id]: count }))}
                save={save}
              />
            ),
        )}
        {!set.emotions.length && <p className="hint">씬이 없습니다.</p>}
      </div>
    </Card>
  );
}
