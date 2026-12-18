import type { Character } from '../../../core/domain/types';
import {
  addPromptSet,
  patchItem,
  removePromptSet,
  repairPromptSetRefs,
  updatePromptSet,
} from '../../../core/model/mutations';
import { Card, Menu, PromptField } from '../../components/ui';
import { revealRow } from '../../components/revealRow';
import { toast, updateLibrary, useStore } from '../../store';

export function CharacterEditor({ character }: { character: Character }) {
  const save = (recipe: (item: Character) => Character) =>
    updateLibrary((library) => {
      const next = patchItem(library, 'characters', character.id, recipe);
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
  return (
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
  );
}
