import { useState } from 'react';
import { formatCompactTokens, formatUsd } from '../../core/ai/agentMetrics';
import type { AgentSessionSummary } from '../../core/ai/types';
import {
  deleteAgentSession,
  exportAgentMarkdown,
  renameAgentSession,
  resetAgent,
  switchAgentSession,
} from '../agentStore';
import { Icon } from './Icon';

function formatShortDate(iso: string): string {
  try {
    const d = new Date(iso);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return '';
  }
}

export function AgentSessionMenu({
  sessions,
  running,
  hasMessages,
  onClose,
}: {
  sessions: AgentSessionSummary[];
  running: boolean;
  hasMessages: boolean;
  onClose: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');

  const commitRename = (id: string) => {
    const trimmed = titleDraft.trim();
    setEditingId(null);
    if (!trimmed) return;
    void renameAgentSession(id, trimmed);
  };

  return (
    <div className="ai-session-popover" role="region" aria-label="대화 기록">
      <div className="ai-session-head">
        <b>대화 기록 ({sessions.length})</b>
        <div className="ai-session-head-actions">
          <button
            type="button"
            className="link-button with-icon"
            disabled={!hasMessages}
            title="Markdown 내보내기"
            onClick={() => {
              onClose();
              void exportAgentMarkdown();
            }}
          >
            <Icon name="export" size={12} /> 내보내기
          </button>
          <button
            type="button"
            className="link-button with-icon"
            disabled={running}
            title="새 대화 (/clear)"
            onClick={() => {
              onClose();
              void resetAgent();
            }}
          >
            <Icon name="plus" size={12} /> 새 대화
          </button>
        </div>
      </div>

      {sessions.length === 0 ? (
        <p className="hint ai-session-empty">저장된 대화가 없습니다.</p>
      ) : (
        <ul className="ai-session-list">
          {sessions.map((item) => (
            <li key={item.id} className={`ai-session-item ${item.active ? 'active' : ''}`}>
              {editingId === item.id ? (
                <input
                  type="text"
                  className="ai-session-rename"
                  value={titleDraft}
                  autoFocus
                  maxLength={80}
                  onChange={(event) => setTitleDraft(event.target.value)}
                  onBlur={() => commitRename(item.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') commitRename(item.id);
                    if (event.key === 'Escape') setEditingId(null);
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="ai-session-pick"
                  disabled={running}
                  onClick={() => {
                    onClose();
                    if (!item.active) void switchAgentSession(item.id);
                  }}
                >
                  <span className="ai-session-title">{item.title}</span>
                  <small className="ai-session-meta">
                    {formatShortDate(item.updatedAt)} · {item.messageCount}건
                    {item.totalTokens > 0 ? ` · ${formatCompactTokens(item.totalTokens)} tok` : ''}
                    {item.totalCostUsd > 0 ? ` · ${formatUsd(item.totalCostUsd)}` : ''}
                  </small>
                </button>
              )}
              <div className="ai-session-row-actions">
                <button
                  type="button"
                  className="icon-button"
                  title="이름 바꾸기"
                  aria-label="이름 바꾸기"
                  onClick={() => {
                    setEditingId(item.id);
                    setTitleDraft(item.title);
                  }}
                >
                  <Icon name="edit" size={12} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  title="삭제"
                  aria-label="삭제"
                  disabled={running}
                  onClick={() => void deleteAgentSession(item.id)}
                >
                  <Icon name="trash" size={12} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
