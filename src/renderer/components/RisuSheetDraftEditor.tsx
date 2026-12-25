import { useState } from 'react';
import type { RisuSheetDraft, SheetLoreEntry } from '../../core/domain/types';
import { newId } from '../../core/model/defaults';
import { cleanRisuSheetDraft } from '../../core/model/folders';
import { Icon } from './Icon';

export function RisuSheetDraftEditor({
  draft,
  defaultLorebookName,
  onChange,
}: {
  draft?: RisuSheetDraft;
  defaultLorebookName?: string;
  onChange: (next: RisuSheetDraft | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = draft ?? {};
  const entries = current.loreEntries ?? [];
  const hasContent = Boolean(cleanRisuSheetDraft(draft));

  const patch = (partial: Partial<RisuSheetDraft>) => {
    onChange(cleanRisuSheetDraft({ ...current, ...partial }));
  };

  const addLore = () => {
    const nextEntry: SheetLoreEntry = {
      id: newId(),
      name: `로어 ${entries.length + 1}`,
      keys: [],
      content: '',
      enabled: true,
    };
    patch({ loreEntries: [...entries, nextEntry] });
  };

  const updateLore = (id: string, partial: Partial<SheetLoreEntry>) => {
    const next = entries.map((entry) => (entry.id === id ? { ...entry, ...partial } : entry));
    onChange({ ...current, loreEntries: next });
  };

  const removeLore = (id: string) => {
    patch({ loreEntries: entries.filter((entry) => entry.id !== id) });
  };

  return (
    <section className="sheet-risu-section">
      <div className="sheet-risu-head">
        <button
          type="button"
          className="sheet-risu-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <Icon name="card" size={13} />
          <b>Risu 카드 초안 · 로어북</b>
          {entries.length > 0 && <span className="pill">로어 {entries.length}</span>}
          {entries.length === 0 && hasContent && <span className="pill">작성됨</span>}
          <span className="sheet-risu-caret">{open ? '접기 ▴' : '펼치기 ▾'}</span>
        </button>
      </div>

      {open && (
        <div className="sheet-risu-body">
          <div className="two-column-fields">
            <label className="field">
              <span>제작자</span>
              <input
                type="text"
                value={current.creator ?? ''}
                placeholder="제작자 이름"
                onChange={(event) => patch({ creator: event.target.value })}
              />
            </label>
            <label className="field">
              <span>태그 (쉼표 구분)</span>
              <input
                type="text"
                value={(current.tags ?? []).join(', ')}
                placeholder="fantasy, idol, oc"
                onChange={(event) =>
                  patch({
                    tags: event.target.value
                      .split(',')
                      .map((t) => t.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
          </div>

          <label className="field">
            <span>시나리오 · 상황</span>
            <textarea
              rows={2}
              value={current.scenario ?? ''}
              placeholder="대화 시작 배경과 관계 설정"
              onChange={(event) => patch({ scenario: event.target.value })}
            />
          </label>

          <label className="field">
            <span>첫 대사</span>
            <textarea
              rows={3}
              value={current.firstMessage ?? ''}
              placeholder="캐릭터의 첫 메시지 초안"
              onChange={(event) => patch({ firstMessage: event.target.value })}
            />
          </label>

          <div className="sheet-lore-box">
            <div className="sheet-lore-head">
              <span>로어북 ({entries.length})</span>
              <div className="sheet-lore-actions">
                <input
                  type="text"
                  className="sheet-lore-bookname"
                  value={current.lorebookName ?? ''}
                  placeholder={defaultLorebookName || '로어북 이름'}
                  aria-label="로어북 이름"
                  onChange={(event) => patch({ lorebookName: event.target.value })}
                />
                <button type="button" className="with-icon" onClick={addLore}>
                  <Icon name="plus" size={12} /> 항목 추가
                </button>
              </div>
            </div>

            {entries.length > 0 && (
              <div className="sheet-lore-list">
                {entries.map((entry) => (
                  <div key={entry.id} className="sheet-lore-item">
                    <div className="sheet-lore-row">
                      <input
                        type="text"
                        value={entry.name}
                        placeholder="항목 이름"
                        aria-label="로어 항목 이름"
                        onChange={(event) => updateLore(entry.id, { name: event.target.value })}
                      />
                      <input
                        type="text"
                        value={entry.keys.join(', ')}
                        placeholder="활성화 키워드 (쉼표)"
                        aria-label="활성화 키워드"
                        onChange={(event) =>
                          updateLore(entry.id, {
                            keys: event.target.value
                              .split(',')
                              .map((k) => k.trim())
                              .filter(Boolean),
                          })
                        }
                      />
                      <label className="sheet-lore-const" title="항상 포함">
                        <input
                          type="checkbox"
                          checked={entry.constant === true}
                          onChange={(event) =>
                            updateLore(entry.id, { constant: event.target.checked })
                          }
                        />
                        <span>상시</span>
                      </label>
                      <button
                        type="button"
                        className="icon-button danger"
                        title="로어 항목 삭제"
                        aria-label="로어 항목 삭제"
                        onClick={() => removeLore(entry.id)}
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    </div>
                    <textarea
                      rows={2}
                      value={entry.content}
                      placeholder="설정 내용"
                      onChange={(event) => updateLore(entry.id, { content: event.target.value })}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
