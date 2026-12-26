import type { RisuEditableLoreEntry } from '../../../../core/risu/types';
import { Icon } from '../../../components/Icon';

export function RisuLorebookDetail({
  loreShown,
  isPhone,
  totalCount,
  bookName,
  active,
  onToggleLore,
  onBookNameChange,
  onPatchEntry,
  onDuplicate,
  onRemove,
}: {
  loreShown: boolean;
  isPhone: boolean;
  totalCount: number;
  bookName: string;
  active?: RisuEditableLoreEntry;
  onToggleLore: () => void;
  onBookNameChange: (value: string) => void;
  onPatchEntry: (uid: string, partial: Partial<RisuEditableLoreEntry>) => void;
  onDuplicate: (uid: string) => void;
  onRemove: (uid: string) => void;
}) {
  return (
    <div className="risu-lore-detail-pane">
      <div className="risu-lore-book-row">
        {!loreShown && (
          <button
            type="button"
            className={isPhone ? 'with-icon' : 'icon-button'}
            title="로어북 목록 펼치기"
            aria-label="로어북 목록 펼치기"
            onClick={onToggleLore}
          >
            <Icon name={isPhone ? 'chevron-left' : 'chevron'} size={15} />
            {isPhone && <span>목록 ({totalCount})</span>}
          </button>
        )}
        <label className="field">
          <span>로어북 이름</span>
          <input
            type="text"
            value={bookName}
            onChange={(event) => onBookNameChange(event.target.value)}
          />
        </label>
      </div>

      {active ? (
        <>
          <div className="risu-section-head">
            <b>항목 편집</b>
            <div className="risu-lore-detail-actions">
              <button
                type="button"
                className="link-button with-icon"
                title="복제 (Ctrl+J)"
                onClick={() => onDuplicate(active.uid)}
              >
                <Icon name="copy" size={12} /> 복제
              </button>
              <button
                type="button"
                className="link-button danger with-icon"
                onClick={() => onRemove(active.uid)}
              >
                <Icon name="trash" size={12} /> 삭제
              </button>
            </div>
          </div>
          <div className="three-column-fields">
            <label className="field">
              <span>이름</span>
              <input
                type="text"
                value={active.name}
                onChange={(event) => onPatchEntry(active.uid, { name: event.target.value })}
              />
            </label>
            <label className="field">
              <span>배치 순서</span>
              <input
                type="number"
                min={0}
                max={1000}
                value={active.insertionOrder}
                onChange={(event) =>
                  onPatchEntry(active.uid, { insertionOrder: Number(event.target.value) || 0 })
                }
              />
            </label>
            <label className="field">
              <span>발동 확률</span>
              <input
                type="number"
                min={0}
                max={100}
                placeholder="100%"
                value={active.activationPercent ?? ''}
                onChange={(event) => {
                  const raw = event.target.value.trim();
                  if (!raw) {
                    onPatchEntry(active.uid, { activationPercent: undefined });
                    return;
                  }
                  const parsed = Math.max(0, Math.min(100, Number(raw) || 0));
                  onPatchEntry(active.uid, { activationPercent: parsed });
                }}
              />
            </label>
          </div>
          {!active.constant && (
            <>
              <label className="field">
                <span>활성화 키</span>
                <input
                  type="text"
                  value={active.keys.join(', ')}
                  placeholder='","로 구분 (예: 의상, 드레스, dress)'
                  onChange={(event) =>
                    onPatchEntry(active.uid, {
                      keys: event.target.value
                        .split(',')
                        .map((k) => k.trim())
                        .filter(Boolean),
                    })
                  }
                />
              </label>
              {active.selective && !active.useRegex && (
                <label className="field">
                  <span>두번째 키</span>
                  <input
                    type="text"
                    value={active.secondaryKeys.join(', ')}
                    placeholder='","로 구분'
                    onChange={(event) =>
                      onPatchEntry(active.uid, {
                        secondaryKeys: event.target.value
                          .split(',')
                          .map((k) => k.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                </label>
              )}
            </>
          )}
          <div className="risu-lore-flags">
            <label>
              <input
                type="checkbox"
                checked={active.enabled}
                onChange={(event) => onPatchEntry(active.uid, { enabled: event.target.checked })}
              />
              <span>활성화</span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={active.constant}
                onChange={(event) => onPatchEntry(active.uid, { constant: event.target.checked })}
              />
              <span>언제나 활성화</span>
            </label>
            {!active.constant && !active.useRegex && (
              <label>
                <input
                  type="checkbox"
                  checked={active.selective}
                  onChange={(event) =>
                    onPatchEntry(active.uid, { selective: event.target.checked })
                  }
                />
                <span>멀티플 키</span>
              </label>
            )}
            {!active.constant && (
              <label>
                <input
                  type="checkbox"
                  checked={active.useRegex}
                  onChange={(event) =>
                    onPatchEntry(active.uid, {
                      useRegex: event.target.checked,
                      ...(event.target.checked ? { selective: false } : {}),
                    })
                  }
                />
                <span>정규식 사용</span>
              </label>
            )}
          </div>
          <label className="field risu-lore-content">
            <span>프롬프트</span>
            <textarea
              rows={12}
              value={active.content}
              onChange={(event) => onPatchEntry(active.uid, { content: event.target.value })}
            />
          </label>
        </>
      ) : (
        <p className="hint">항목이 없습니다.</p>
      )}
    </div>
  );
}
