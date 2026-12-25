import { useState } from 'react';
import type { Character, CharacterProfile } from '../../../core/domain/types';
import { createProject } from '../../../core/model/defaults';
import { cleanCharacterProfile } from '../../../core/model/folders';
import {
  addPromptSet,
  patchItem,
  removePromptSet,
  repairPromptSetRefs,
  updatePromptSet,
} from '../../../core/model/mutations';
import { Card, Menu, PromptField } from '../../components/ui';
import { revealRow } from '../../components/revealRow';
import { openProject, toast, updateLibrary, useLibrary, useStore } from '../../store';

export function CharacterEditor({ character }: { character: Character }) {
  const library = useLibrary();
  const hasProfile = Boolean(character.profile);
  const [sheetOpen, setSheetOpen] = useState(hasProfile);
  const [lastCharacterId, setLastCharacterId] = useState(character.id);
  if (lastCharacterId !== character.id) {
    setLastCharacterId(character.id);
    setSheetOpen(hasProfile);
  }

  const save = (recipe: (item: Character) => Character) =>
    updateLibrary((current) => {
      const next = patchItem(current, 'characters', character.id, recipe);
      const updated = next.characters.find((item) => item.id === character.id)!;
      return repairPromptSetRefs(next, updated);
    });

  const add = (name?: string, values?: { positive?: string; negative?: string }) => {
    let id = '';
    save((item) => {
      const added = addPromptSet(item, name, values);
      id = added.setId;
      return added.character;
    });
    revealRow(id);
  };

  const patchProfile = (partial: Partial<CharacterProfile>) =>
    save((item) => {
      const merged = cleanCharacterProfile({
        ...item.profile,
        ...partial,
        updatedAt: new Date().toISOString(),
      });
      const next = { ...item };
      if (merged) next.profile = merged;
      else delete next.profile;
      return next;
    });

  const clearProfile = () => {
    save((item) => {
      const next = { ...item };
      delete next.profile;
      return next;
    });
    toast('캐릭터 시트를 비웠습니다.');
  };

  const createProjectFromSheet = () => {
    const folderBrief = character.folder ? library.folderBriefs?.[character.folder] : undefined;
    const presetId =
      [
        character.profile?.preferredPresetId,
        folderBrief?.preferredPresetId,
        library.presets[0]?.id,
      ].find((id) => id && library.presets.some((item) => item.id === id)) ??
      library.presets[0]?.id;
    const emotionSetId =
      [
        character.profile?.preferredEmotionSetId,
        folderBrief?.preferredEmotionSetId,
        library.emotionSets[0]?.id,
      ].find((id) => id && library.emotionSets.some((item) => item.id === id)) ??
      library.emotionSets[0]?.id;
    if (!presetId || !emotionSetId) {
      toast('생성 설정 또는 씬 모음이 없어 작업을 만들 수 없습니다.', 'error');
      return;
    }
    const project = createProject(character.name, {
      presetId,
      character,
      emotionSetId,
      referenceId: library.references[0]?.id ?? '',
      mode: 'txt2img',
    });
    if (character.folder) project.folder = character.folder;
    updateLibrary((current) => ({ ...current, projects: [...current.projects, project] }));
    openProject(project.id);
    toast(`「${project.name}」 작업을 만들었습니다.`);
  };

  const profile = character.profile ?? {};

  return (
    <>
      <Card
        sticky
        title="캐릭터 프롬프트 세트"
        actions={
          <button className="accent" onClick={() => add()}>
            ＋ 프롬프트 세트 추가
          </button>
        }
      >
        {character.promptSets.map((set, index) => (
          <section className="prompt-set" key={set.id} data-row-id={set.id}>
            <div className="prompt-set-head">
              <input
                className="inline-name"
                value={set.name}
                aria-label="세트 이름"
                onChange={(event) =>
                  save((item) => updatePromptSet(item, set.id, { name: event.target.value }))
                }
              />
              <Menu
                label="⋯"
                items={[
                  {
                    label: '이 세트 복제',
                    onSelect: () => add(`${set.name} 복사본`, set),
                  },
                  {
                    label: '삭제',
                    danger: true,
                    disabled: character.promptSets.length <= 1,
                    onSelect: () => {
                      const before = useStore.getState().library!;
                      const label = set.name.trim() || '프롬프트 세트';
                      save((item) => removePromptSet(item, set.id));
                      toast(`「${label}」 세트를 삭제했습니다.`, 'info', {
                        label: '실행 취소',
                        onClick: () => updateLibrary(() => before),
                      });
                    },
                  },
                ]}
              />
              {index === 0 && <span className="pill">기본</span>}
            </div>
            <div className="two-column">
              <PromptField
                label="캐릭터 포지티브"
                value={set.positive}
                rows={4}
                placeholder="외형, 복장, 정체성 등 캐릭터 전용 태그"
                onChange={(positive) => save((item) => updatePromptSet(item, set.id, { positive }))}
              />
              <PromptField
                label="캐릭터 네거티브"
                tone="negative"
                value={set.negative}
                rows={4}
                onChange={(negative) => save((item) => updatePromptSet(item, set.id, { negative }))}
              />
            </div>
          </section>
        ))}
      </Card>

      <Card
        title="캐릭터 시트"
        subtitle={hasProfile ? profile.summary || '작성됨' : undefined}
        actions={
          <div className="brief-card-actions">
            {hasProfile && profile.sourceCardName && (
              <span className="pill">{profile.sourceCardName}</span>
            )}
            <button type="button" onClick={createProjectFromSheet}>
              이 구성으로 새 작업
            </button>
            <button type="button" className="link-button" onClick={() => setSheetOpen((v) => !v)}>
              {sheetOpen ? '접기' : '펼치기'}
            </button>
          </div>
        }
      >
        {sheetOpen && (
          <div className="brief-form">
            <label className="field">
              <span>역할 · 요약</span>
              <input
                type="text"
                value={profile.summary ?? ''}
                placeholder="예: 쿨데레 아이돌, 차분한 보컬 담당"
                onChange={(event) => patchProfile({ summary: event.target.value })}
              />
            </label>

            <label className="field">
              <span>외형 · 의상 특징</span>
              <textarea
                rows={3}
                value={profile.appearance ?? ''}
                placeholder="머리색, 눈, 체형, 대표 의상 및 소품 포인트"
                onChange={(event) => patchProfile({ appearance: event.target.value })}
              />
            </label>

            <div className="two-column-fields">
              <label className="field">
                <span>성격 · 연출 톤</span>
                <textarea
                  rows={2}
                  value={profile.personality ?? ''}
                  placeholder="표정 경향, 시선, 포즈 분위기"
                  onChange={(event) => patchProfile({ personality: event.target.value })}
                />
              </label>
              <label className="field">
                <span>주의 · 금지 사항</span>
                <textarea
                  rows={2}
                  value={profile.styleNotes ?? ''}
                  placeholder="피해야 할 요소, 일관성 주의점"
                  onChange={(event) => patchProfile({ styleNotes: event.target.value })}
                />
              </label>
            </div>

            <div className="two-column-fields">
              <label className="field">
                <span>권장 생성 설정</span>
                <select
                  value={profile.preferredPresetId ?? ''}
                  onChange={(event) => patchProfile({ preferredPresetId: event.target.value })}
                >
                  <option value="">미지정</option>
                  {library.presets.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>권장 씬 모음</span>
                <select
                  value={profile.preferredEmotionSetId ?? ''}
                  onChange={(event) => patchProfile({ preferredEmotionSetId: event.target.value })}
                >
                  <option value="">미지정</option>
                  {library.emotionSets.map((set) => (
                    <option key={set.id} value={set.id}>
                      {set.name} ({set.emotions.length})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="brief-footer-row">
              <label className="field">
                <span>출처 카드</span>
                <input
                  type="text"
                  value={profile.sourceCardName ?? ''}
                  placeholder="예: luna_lapis.charx"
                  onChange={(event) => patchProfile({ sourceCardName: event.target.value })}
                />
              </label>
              {hasProfile && (
                <button type="button" className="link-button danger" onClick={clearProfile}>
                  시트 비우기
                </button>
              )}
            </div>
          </div>
        )}
      </Card>
    </>
  );
}
