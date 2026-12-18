import type { AidMode, CharacterReference, Project, Vibe } from '../../core/domain/types';
import { aidItems, projectAid, projectAidMode, type AidChoice } from '../../core/model/defaults';
import {
  modelLabel,
  supportsReferenceAid,
  supportsV5ReferenceOptions,
} from '../../core/providers/NaiModels';
import { withRo } from '../lib/korean';
import { pictureMedia, toast, useLibrary } from '../store';
import { ChecklistChip, type ChecklistItem } from './ChainChip';
import { Toggle } from './ui';

const AID_MODES: Record<AidMode, string> = { character: '레퍼런스', vibe: '바이브' };

export type AidValue = AidChoice & Pick<Project, 'normalizeVibes'>;

/** 캐릭터 레퍼런스와 바이브는 함께 쓰지 않는다. 방식을 바꿔도 다른 쪽에서 고른 것은 남는다. */
export function AidChip(props: {
  value: AidValue;
  onChange: (patch: Partial<AidValue>) => void;
  /** V4.5가 아니면 경고 색 */
  model?: string;
  inpaint: boolean;
}) {
  const library = useLibrary();
  const { value, onChange: patch } = props;
  const mode = projectAidMode(value);
  const aid = projectAid(library, value);
  const character = mode === 'character';
  const unsupported = Boolean(props.model && !supportsReferenceAid(props.model, mode));
  const costumeUnsupported = Boolean(
    character &&
    props.model &&
    !supportsV5ReferenceOptions(props.model) &&
    aid?.kind === 'character' &&
    aid.references.some((entry) => entry.item?.target === 'costume'),
  );
  const missing = aidItems(aid).some((item) => !item?.image) || unsupported || costumeUnsupported;
  const row = (item: CharacterReference | Vibe): ChecklistItem => ({
    id: item.id,
    name: item.name,
    folder: item.folder,
    thumb: item.image ? pictureMedia(item.image.file) : '',
    hint: item.image ? undefined : '이미지 없음',
  });
  const next: AidMode = character ? 'vibe' : 'character';
  const section = character ? 'characterReferences' : 'vibes';
  const list: Array<CharacterReference | Vibe> = character
    ? library.characterReferences
    : library.vibes;
  const field = character ? 'characterReferenceIds' : 'vibeIds';
  const ids = value[field];
  const label = character ? '캐릭터 레퍼런스' : '바이브';
  const names = ids.map((id) => list.find((item) => item.id === id)?.name ?? '(없음)');
  const first = list.find((item) => item.id === ids[0]);
  const switchMode = {
    title: `${withRo(AID_MODES[next])} 바꾸기`,
    run: () => patch({ aidMode: next }),
  };
  return (
    <ChecklistChip
      label={{
        text: '참고',
        icon: character ? 'portrait' : 'vibe',
        usage: character ? 'V4.5·V5' : 'V4.5 전용',
      }}
      iconAction={switchMode}
      missing={Boolean(aid) && missing}
      before={
        <span className="segmented chain-chip-switch">
          <button className="active blue" title={switchMode.title} onClick={switchMode.run}>
            {AID_MODES[mode]}
          </button>
        </span>
      }
      section={section}
      itemId={ids.length === 1 ? ids[0] : undefined}
      value={
        !names.length
          ? '사용 안 함'
          : names.length > 2
            ? `${names[0]} 외 ${names.length - 1}개`
            : names.join(', ')
      }
      thumb={first?.image ? pictureMedia(first.image.file) : undefined}
      items={[
        ...list.map(row),
        ...ids
          .filter((id) => !list.some((item) => item.id === id))
          .map((id) => ({ id, name: `(삭제된 ${label})`, noEdit: true })),
      ]}
      checked={ids}
      multi
      onPick={(id) =>
        patch({ [field]: ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id] })
      }
      onClear={() => {
        if (!ids.length) return;
        const previous = ids;
        patch({ [field]: [] });
        toast(`${label} 선택을 모두 해제했습니다.`, 'info', {
          label: '실행 취소',
          onClick: () => patch({ [field]: previous }),
        });
      }}
      editSection={section}
      pickTitle={`${label} 선택`}
      empty={`라이브러리에 ${label}가 없습니다.`}
      options={
        <>
          {/* 접은 설정 줄에서는 칩의 전환 버튼이 숨는다. */}
          <div className="segmented full aid-mode" role="group" aria-label="참고 방식">
            {(['character', 'vibe'] as const).map((item) => (
              <button
                key={item}
                className={item === mode ? 'active blue' : ''}
                aria-pressed={item === mode}
                onClick={() => patch({ aidMode: item })}
              >
                {AID_MODES[item]}
              </button>
            ))}
          </div>
          {unsupported ? (
            <p className="warning-box aid-warning">
              {modelLabel(props.model!)}에서는 {label}를 사용할 수 없습니다.{' '}
              {character ? 'V4.5 또는 V5' : 'V4.5'} 모델로 바꾸십시오.
            </p>
          ) : costumeUnsupported ? (
            <p className="warning-box aid-warning">
              의상 레퍼런스는 V5 모델에서만 사용할 수 있습니다. V5 모델로 바꾸십시오.
            </p>
          ) : (
            // V4.5 인페인트에서는 캐릭터 레퍼런스 결과가 나빴다. V5는 정식 지원한다.
            character &&
            props.inpaint &&
            (!props.model || !supportsV5ReferenceOptions(props.model)) && (
              <p className="warning-box aid-warning">
                V4.5 인페인트에서는 캐릭터 레퍼런스 사용 시 이미지가 제대로 생성되지 않을 수
                있습니다.
              </p>
            )
          )}
          {!character && (
            <Toggle
              label="세기 합 맞추기 (Normalize Reference Strengths)"
              checked={value.normalizeVibes ?? true}
              onChange={(normalizeVibes) => patch({ normalizeVibes })}
            />
          )}
        </>
      }
    />
  );
}
