import { describe, expect, it } from 'vitest';
import type { Emotion, SceneOption } from '../../src/core/domain/types';
import { composeRequestPrompts } from '../../src/core/jobs/JobBuilder';
import { createDefaultLibrary, createPreset } from '../../src/core/model/defaults';
import {
  comboPrompts,
  defaultOpenIds,
  defaultPromptTab,
  emotionHasText,
  mergeableFirstSlot,
  mergeFirstSlot,
  moveScenePromptToSlot,
  optionWithText,
  recordedScenePrompts,
  sameScenePrompts,
  sceneCombos,
  sceneRepeatedTags,
  sceneSummary,
} from '../../src/core/model/sceneCombos';
import { librarySchema } from '../../src/core/validation/schemas';

const option = (id: string, prompt: string, characterPrompts: string[] = []): SceneOption => ({
  id,
  prompt,
  characterPrompts,
  enabled: true,
});

const scene = (patch: Partial<Emotion> = {}): Emotion => ({
  id: 'e',
  name: '씬',
  prompt: 'sitting',
  extraPrompts: ['waving'],
  slots: [[option('a', 'morning', ['', 'smile']), option('b', 'night')]],
  ...patch,
});

const allPrompts = (emotion: Emotion) =>
  sceneCombos(emotion).map((combo) => comboPrompts(emotion, combo));

describe('sceneRepeatedTags', () => {
  it('씬 프롬프트와 후보, 다른 칸의 후보끼리 겹친 태그만 센다', () => {
    const repeated = sceneRepeatedTags(
      scene({
        prompt: 'sitting, smile',
        slots: [
          [option('a', 'smile'), option('b', 'night, chair')],
          [option('c', 'chair'), option('d', 'night')],
          [{ ...option('e', 'sitting'), enabled: false }],
        ],
      }),
    );
    expect([...repeated(0)].sort()).toEqual(['chair', 'night', 'smile']);
  });

  it('같은 칸의 후보끼리는 겹치지 않고, 캐릭터 몫은 그 캐릭터 칸과 센다', () => {
    const repeated = sceneRepeatedTags(
      scene({
        prompt: 'smile',
        extraPrompts: ['waving'],
        slots: [[option('a', 'night', ['smile', 'waving']), option('b', 'night')]],
      }),
    );
    expect([...repeated(0)]).toEqual(['smile']);
    expect([...repeated(1)]).toEqual(['waving']);
  });

  it('씬 프롬프트가 공통 쪽이면 첫 캐릭터 몫은 따로 센다', () => {
    const repeated = sceneRepeatedTags(
      scene({ prompt: 'smile', slots: [[option('a', '', ['smile'])]] }),
      true,
    );
    expect(repeated(0).size).toBe(0);
    expect(repeated(-1).size).toBe(0);
  });
});

describe('씬 프롬프트와 조합 칸 1', () => {
  it('칸 1로 옮겨도 만들어지는 프롬프트가 같다', () => {
    const emotion = scene();
    const moved = { ...emotion, ...moveScenePromptToSlot(emotion, 'fixed') };
    expect(moved.prompt).toBe('');
    expect(moved.slots).toHaveLength(2);
    expect(allPrompts(moved)).toEqual(allPrompts(emotion));
  });

  it('후보 하나뿐인 칸 1을 합쳐도 만들어지는 프롬프트가 같다', () => {
    const emotion = scene({ slots: [[option('x', 'outdoors', ['', 'smile'])], ...scene().slots!] });
    const merged = { ...emotion, ...mergeFirstSlot(emotion) };
    expect(merged.prompt).toBe('sitting, outdoors');
    expect(merged.extraPrompts).toEqual(['waving, smile']);
    expect(merged.slots).toHaveLength(1);
    expect(allPrompts(merged)).toEqual(allPrompts(emotion));
  });

  it('후보가 여럿이거나 첫 캐릭터 몫이 있으면 합치지 않는다', () => {
    expect(mergeFirstSlot(scene())).toBeUndefined();
    expect(mergeFirstSlot(scene({ slots: [[option('x', 'a', ['b'])]] }))).toBeUndefined();
  });

  it('옮긴 뒤 다시 합치면 처음으로 돌아온다', () => {
    const emotion = scene();
    const moved = { ...emotion, ...moveScenePromptToSlot(emotion, 'fixed') };
    expect({ ...moved, ...mergeFirstSlot(moved) }).toEqual(emotion);
  });

  it('캐릭터 끝 위치에서는 SD Studio 단일 칸(firstCharacter)도 손실 없이 합친다', () => {
    const preset = createPreset('P', {
      commonPositive: 'masterpiece',
      backPositive: 'best quality',
    });
    const characters = [
      { positive: '1girl, |, blue eyes', negative: '' },
      { positive: '1boy, short hair', negative: '' },
    ];
    const sdScene = scene({
      prompt: '',
      extraPrompts: undefined,
      slots: [[option('x', '', ['smile, glasses', 'waving'])]],
    });

    expect(mergeableFirstSlot(sdScene, true)).toBeUndefined();
    expect(mergeFirstSlot(sdScene, true)).toBeUndefined();

    const merged = { ...sdScene, ...mergeFirstSlot(sdScene, false) };
    expect(merged.prompt).toBe('smile, glasses');
    expect(merged.extraPrompts).toEqual(['waving']);
    expect(merged.slots).toBeUndefined();

    const composeAll = (emotion: Emotion) =>
      sceneCombos(emotion).map((combo) =>
        composeRequestPrompts(preset, characters, comboPrompts(emotion, combo)),
      );
    expect(composeAll(merged)).toEqual(composeAll(sdScene));

    // 뒤 칸도 캐릭터 몫만 있으면 순서가 같아 합칠 수 있다.
    const multiSdScene = scene({
      prompt: '',
      extraPrompts: undefined,
      slots: [
        [option('x', '', ['smile'])],
        [option('y1', '', ['uniform']), option('y2', '', ['casual'])],
      ],
    });
    const mergedMulti = { ...multiSdScene, ...mergeFirstSlot(multiSdScene, false) };
    expect(mergedMulti.prompt).toBe('smile');
    expect(mergedMulti.slots).toHaveLength(1);
    expect(composeAll(mergedMulti)).toEqual(composeAll(multiSdScene));

    // 뒤 칸에 씬 자리(prompt)가 있으면 순서가 바뀌므로 합치지 않는다.
    const conflictingRest = scene({
      prompt: '',
      extraPrompts: undefined,
      slots: [[option('x', '', ['smile'])], [option('y', 'outdoors', ['uniform'])]],
    });
    expect(mergeFirstSlot(conflictingRest, false)).toBeUndefined();

    // 씬 자리와 첫 캐릭터 몫이 모두 비었으면 어느 위치에서든 합칠 수 있다.
    const extraOnly = scene({
      prompt: '',
      extraPrompts: undefined,
      slots: [[option('x', '', ['', 'waving'])]],
    });
    expect(mergeFirstSlot(extraOnly, true)).toEqual({
      prompt: '',
      extraPrompts: ['waving'],
      slots: undefined,
    });
    expect(mergeFirstSlot(extraOnly, false)).toEqual({
      prompt: '',
      extraPrompts: ['waving'],
      slots: undefined,
    });
  });
});

describe('접힌 씬 요약과 기본 프롬프트 탭', () => {
  it('공백만 정리해 s 글자를 지우지 않고, SD Studio 첫 캐릭터·추가 캐릭터 몫도 요약한다', () => {
    expect(
      sceneSummary(scene({ prompt: '## note ##\nsmile,   glasses\nstanding', slots: undefined })),
    ).toEqual({
      prompt: 'smile, glasses standing',
      extras: 1,
      combos: 1,
    });

    const sdScene = scene({
      prompt: '',
      extraPrompts: undefined,
      slots: [[option('a', '', ['smile, glasses', 'waving'])]],
    });
    expect(sceneSummary(sdScene)).toEqual({
      prompt: 'smile, glasses',
      extras: 1,
      combos: 1,
    });

    const onlyExtra = scene({
      prompt: '',
      extraPrompts: undefined,
      slots: [[option('a', '', ['', 'waving'])]],
    });
    expect(sceneSummary(onlyExtra)).toEqual({
      prompt: 'waving',
      extras: 1,
      combos: 1,
    });
  });

  it('고정 프롬프트 없이 조합 칸만 있으면 조합 탭을, 조합 칸이 없으면 씬 탭을 기본으로 연다', () => {
    const sdScene = scene({
      prompt: '',
      extraPrompts: undefined,
      slots: [[option('a', '', ['smile'])]],
    });
    const plainScene = scene({ prompt: 'smile', slots: undefined });
    const mixedScene = scene({ prompt: 'smile', slots: [[option('a', 'outdoors')]] });

    expect(defaultPromptTab(sdScene, 'scene')).toBe('combos');
    expect(defaultPromptTab(plainScene, 'combos')).toBe('scene');
    expect(defaultPromptTab(mixedScene, 'scene')).toBe('scene');
    expect(defaultPromptTab(mixedScene, 'combos')).toBe('combos');
  });
});

describe('프롬프트 복원', () => {
  const record = {
    emotionPrompt: 'standing',
    emotionExtraPrompts: ['bowing'],
    comboKey: 'a',
    comboOptions: [{ prompt: 'evening', characterPrompts: ['', 'cry'] }],
  };

  it('고른 후보와 캐릭터 칸까지 기록 당시로 돌린다', () => {
    const emotion = scene({
      slots: [[option('a', 'morning', ['', 'smile']), option('b', 'night')]],
    });
    const restored = recordedScenePrompts(emotion, record);
    expect(restored.prompt).toBe('standing');
    expect(restored.extraPrompts).toEqual(['bowing']);
    expect(restored.slots?.[0][0]).toMatchObject({
      prompt: 'evening',
      characterPrompts: ['', 'cry'],
    });
    expect(restored.slots?.[0][1].prompt).toBe('night');
    expect(sameScenePrompts({ ...emotion, ...restored }, restored)).toBe(true);
    expect(sameScenePrompts(emotion, restored)).toBe(false);
  });

  it('지운 후보와 예전 기록에 없는 값은 지금 것을 둔다', () => {
    const emotion = scene({ slots: [[option('b', 'night')]] });
    const restored = recordedScenePrompts(emotion, { emotionPrompt: 'standing', comboKey: 'a' });
    expect(restored.extraPrompts).toEqual(['waving']);
    expect(restored.slots).toEqual(emotion.slots);
  });

  it('끝의 빈 캐릭터 칸은 없는 것과 같다', () => {
    const emotion = scene({ extraPrompts: ['waving', ''] });
    expect(sameScenePrompts(emotion, { ...emotion, extraPrompts: ['waving'] })).toBe(true);
  });
});

describe('씬 상세 조합 후보 펼침', () => {
  const slot = ['a', 'b', 'c'].map((id) => ({
    id,
    prompt: id,
    characterPrompts: [],
    enabled: true,
  }));

  it('설정에 따라 첫 후보만, 모두, 하나도 펼치지 않아', () => {
    expect([...defaultOpenIds(slot, 'first')]).toEqual(['a']);
    expect([...defaultOpenIds(slot, 'all')]).toEqual(['a', 'b', 'c']);
    expect(defaultOpenIds(slot, 'none').size).toBe(0);
    expect(defaultOpenIds([], 'first').size).toBe(0);
  });

  it('예전 설정에는 첫 후보만 펼침이 들어가', () => {
    const library = createDefaultLibrary();
    const parsed = librarySchema.parse({
      ...library,
      settings: { ...library.settings, layout: { focusLevel: 'panels', edgePeek: false } },
    });
    expect(parsed.settings.layout.comboOptions).toBe('first');
  });
});

describe('찾기 결과로 옮겨 가기', () => {
  it('글이나 후보 이름이 든 후보와 그 칸을 찾아', () => {
    const emotion = scene({
      slots: [
        [{ ...option('a', 'morning'), name: '아침 복장' }],
        [option('b', 'x', ['', 'smile'])],
      ],
    });
    expect(optionWithText(emotion.slots!, 'smile')).toEqual({ slot: 1, id: 'b' });
    expect(optionWithText(emotion.slots!, '아침 복장')).toEqual({ slot: 0, id: 'a' });
    expect(optionWithText(emotion.slots!, 'smil')).toBeUndefined();
    expect(emotionHasText(emotion, 'waving')).toBe(true);
    expect(emotionHasText(emotion, 'smile')).toBe(true);
    expect(emotionHasText(emotion, '아침 복장')).toBe(true);
    expect(emotionHasText(emotion, 'night')).toBe(false);
  });
});
