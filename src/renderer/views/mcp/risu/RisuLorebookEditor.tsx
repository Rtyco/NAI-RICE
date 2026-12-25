import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { RisuCardSummary, RisuEditableLoreEntry } from '../../../../core/risu/types';
import { showContextMenu } from '../../../components/contextMenuStore';
import { Icon } from '../../../components/Icon';
import { saveRisuLorebook } from '../../../risuStore';

export function RisuLorebookEditor({ summary }: { summary: RisuCardSummary }) {
  const [bookName, setBookName] = useState(summary.lorebookName);
  const [entries, setEntries] = useState<RisuEditableLoreEntry[]>(summary.loreEntries);
  const [query, setQuery] = useState('');
  const [selectedUid, setSelectedUid] = useState<string | undefined>(summary.loreEntries[0]?.uid);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setBookName(summary.lorebookName);
    setEntries(summary.loreEntries);
    setSelectedUid((prev) =>
      summary.loreEntries.some((item) => item.uid === prev) ? prev : summary.loreEntries[0]?.uid,
    );
  }, [summary.sessionId, summary.lorebookName, summary.loreEntries]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const commit = (nextName: string, nextEntries: RisuEditableLoreEntry[]) => {
    setBookName(nextName);
    setEntries(nextEntries);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void saveRisuLorebook(nextName, nextEntries), 220);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) =>
      `${entry.name} ${entry.keys.join(' ')} ${entry.content}`.toLowerCase().includes(q),
    );
  }, [entries, query]);

  const active = entries.find((item) => item.uid === selectedUid) ?? filtered[0];

  const addEntry = () => {
    const uid = `new:${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const next: RisuEditableLoreEntry = {
      uid,
      name: `로어 항목 ${entries.length + 1}`,
      keys: [],
      content: '',
      enabled: true,
      constant: false,
      insertionOrder: (entries.length + 1) * 10,
    };
    const nextList = [...entries, next];
    setSelectedUid(uid);
    commit(bookName, nextList);
  };

  const patchEntry = (uid: string, partial: Partial<RisuEditableLoreEntry>) => {
    commit(
      bookName,
      entries.map((item) => (item.uid === uid ? { ...item, ...partial } : item)),
    );
  };

  const removeEntry = (uid: string) => {
    const nextList = entries.filter((item) => item.uid !== uid);
    if (selectedUid === uid) setSelectedUid(nextList[0]?.uid);
    commit(bookName, nextList);
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!filtered.length) return;
    const idx = active ? filtered.findIndex((item) => item.uid === active.uid) : -1;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedUid(filtered[Math.min(filtered.length - 1, idx + 1)].uid);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedUid(filtered[Math.max(0, idx === -1 ? 0 : idx - 1)].uid);
    } else if (event.key === ' ' && active) {
      event.preventDefault();
      patchEntry(active.uid, { enabled: !active.enabled });
    }
  };

  const onEntryContextMenu = (event: MouseEvent, entry: RisuEditableLoreEntry) => {
    setSelectedUid(entry.uid);
    showContextMenu(event, [
      {
        label: entry.enabled ? '비활성화' : '활성화',
        accessKey: 'T',
        onSelect: () => patchEntry(entry.uid, { enabled: !entry.enabled }),
      },
      {
        label: entry.constant ? '항상 활성화 해제' : '항상 활성화',
        accessKey: 'C',
        onSelect: () => patchEntry(entry.uid, { constant: !entry.constant }),
      },
      'divider',
      {
        label: '삭제',
        accessKey: 'D',
        danger: true,
        onSelect: () => removeEntry(entry.uid),
      },
    ]);
  };

  return (
    <div className="risu-lore-split">
      <div className="risu-lore-list-pane">
        <div className="risu-lore-toolbar">
          <input
            type="search"
            value={query}
            placeholder="로어 검색…"
            aria-label="로어북 검색"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                event.stopPropagation();
                setQuery('');
              }
            }}
          />
          <button type="button" className="accent with-icon" onClick={addEntry}>
            <Icon name="plus" size={12} /> 추가
          </button>
        </div>

        <div
          className="risu-lore-items"
          role="listbox"
          aria-label="로어북 항목"
          tabIndex={0}
          onKeyDown={onListKeyDown}
        >
          {filtered.length === 0 ? (
            <p className="hint pad">
              {query.trim() ? (
                <>
                  「{query.trim()}」 검색 결과가 없습니다.{' '}
                  <button type="button" className="link-button" onClick={() => setQuery('')}>
                    검색 지우기
                  </button>
                </>
              ) : (
                '로어북 항목이 없습니다.'
              )}
            </p>
          ) : (
            filtered.map((entry) => (
              <div
                key={entry.uid}
                role="option"
                aria-selected={active?.uid === entry.uid}
                className={`risu-lore-item ${active?.uid === entry.uid ? 'active' : ''} ${entry.enabled ? '' : 'disabled'}`}
                onClick={() => setSelectedUid(entry.uid)}
                onContextMenu={(event) => onEntryContextMenu(event, entry)}
              >
                <input
                  type="checkbox"
                  checked={entry.enabled}
                  title="활성화"
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => patchEntry(entry.uid, { enabled: event.target.checked })}
                />
                <div className="risu-lore-item-text">
                  <b>{entry.name || '(이름 없음)'}</b>
                  <small>
                    {entry.constant ? '항상 활성' : entry.keys.join(', ') || '키워드 없음'}
                  </small>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="risu-lore-detail-pane">
        <label className="field">
          <span>로어북 이름</span>
          <input
            type="text"
            value={bookName}
            onChange={(event) => commit(event.target.value, entries)}
          />
        </label>

        {active ? (
          <>
            <div className="risu-section-head">
              <b>항목 편집</b>
              <button
                type="button"
                className="link-button danger with-icon"
                onClick={() => removeEntry(active.uid)}
              >
                <Icon name="trash" size={12} /> 삭제
              </button>
            </div>
            <div className="two-column-fields">
              <label className="field">
                <span>항목 이름</span>
                <input
                  type="text"
                  value={active.name}
                  onChange={(event) => patchEntry(active.uid, { name: event.target.value })}
                />
              </label>
              <label className="field">
                <span>삽입 순서</span>
                <input
                  type="number"
                  value={active.insertionOrder}
                  onChange={(event) =>
                    patchEntry(active.uid, { insertionOrder: Number(event.target.value) || 0 })
                  }
                />
              </label>
            </div>
            <label className="field">
              <span>키워드</span>
              <input
                type="text"
                value={active.keys.join(', ')}
                disabled={active.constant}
                placeholder="의상, 드레스, dress"
                onChange={(event) =>
                  patchEntry(active.uid, {
                    keys: event.target.value
                      .split(',')
                      .map((k) => k.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
            <div className="risu-lore-flags">
              <label>
                <input
                  type="checkbox"
                  checked={active.enabled}
                  onChange={(event) => patchEntry(active.uid, { enabled: event.target.checked })}
                />
                <span>활성화</span>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={active.constant}
                  onChange={(event) => patchEntry(active.uid, { constant: event.target.checked })}
                />
                <span>항상 활성화</span>
              </label>
            </div>
            <label className="field risu-lore-content">
              <span>내용</span>
              <textarea
                rows={12}
                value={active.content}
                onChange={(event) => patchEntry(active.uid, { content: event.target.value })}
              />
            </label>
          </>
        ) : (
          <p className="hint">항목이 없습니다.</p>
        )}
      </div>
    </div>
  );
}
