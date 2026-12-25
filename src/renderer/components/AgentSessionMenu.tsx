import { useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { formatCompactTokens, formatUsd } from '../../core/ai/agentMetrics';
import type { AgentSessionSummary } from '../../core/ai/types';
import {
  createAgentSession,
  deleteAgentSession,
  exportAgentMarkdown,
  linkAgentSessionProject,
  renameAgentSession,
  switchAgentSession,
} from '../agentStore';
import { useStore } from '../store';
import { showContextMenu } from './contextMenuStore';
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
  const view = useStore((state) => state.view);
  const projects = useStore((state) => state.library?.projects ?? []);
  const currentProject =
    view.kind === 'project' ? projects.find((item) => item.id === view.projectId) : undefined;

  const [scope, setScope] = useState<'all' | 'project'>('all');
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');

  const effectiveScope = currentProject ? scope : 'all';

  const visibleSessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((item) => {
      if (effectiveScope === 'project' && currentProject && item.projectId !== currentProject.id) {
        return false;
      }
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        (item.projectName?.toLowerCase().includes(q) ?? false) ||
        item.model.toLowerCase().includes(q)
      );
    });
  }, [sessions, effectiveScope, currentProject, query]);

  const commitRename = (id: string) => {
    const trimmed = titleDraft.trim();
    setEditingId(null);
    if (!trimmed) return;
    void renameAgentSession(id, trimmed);
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (running || !visibleSessions.length) return;
    const idx = visibleSessions.findIndex((item) => item.active);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const next = visibleSessions[Math.min(visibleSessions.length - 1, idx + 1)];
      if (next && !next.active) void switchAgentSession(next.id);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prev = visibleSessions[Math.max(0, idx === -1 ? 0 : idx - 1)];
      if (prev && !prev.active) void switchAgentSession(prev.id);
    }
  };

  const onItemContextMenu = (event: MouseEvent, item: AgentSessionSummary) => {
    showContextMenu(event, [
      ...(currentProject && item.projectId !== currentProject.id
        ? [
            {
              label: `「${currentProject.name}」 작업에 연결`,
              accessKey: 'L',
              onSelect: () =>
                void linkAgentSessionProject(item.id, {
                  id: currentProject.id,
                  name: currentProject.name,
                }),
            },
          ]
        : []),
      ...(item.projectId
        ? [
            {
              label: '작업 연결 해제 (공통)',
              accessKey: 'U',
              onSelect: () => void linkAgentSessionProject(item.id, undefined),
            },
          ]
        : []),
      {
        label: '이름 바꾸기',
        accessKey: 'R',
        onSelect: () => {
          setEditingId(item.id);
          setTitleDraft(item.title);
        },
      },
      'divider',
      {
        label: '삭제',
        accessKey: 'D',
        danger: true,
        disabled: running,
        onSelect: () => void deleteAgentSession(item.id),
      },
    ]);
  };

  const filtering = Boolean(query.trim()) || effectiveScope === 'project';

  return (
    <div className="ai-session-popover" role="region" aria-label="컨텍스트 · 대화 기록">
      <div className="ai-session-top">
        <div className="ai-session-head">
          <b>
            컨텍스트 ({filtering ? `${visibleSessions.length}/${sessions.length}` : sessions.length}
            )
          </b>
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
              title={currentProject ? `${currentProject.name} 새 컨텍스트` : '새 컨텍스트'}
              onClick={() => {
                onClose();
                void createAgentSession({ bindCurrentProject: Boolean(currentProject) });
              }}
            >
              <Icon name="plus" size={12} /> 새 컨텍스트
            </button>
          </div>
        </div>

        {(currentProject || sessions.length >= 4) && (
          <div className="ai-session-controls">
            {currentProject && (
              <div className="segmented compact" role="group" aria-label="대화 범위">
                <button
                  type="button"
                  className={effectiveScope === 'all' ? 'active' : ''}
                  onClick={() => setScope('all')}
                >
                  전체
                </button>
                <button
                  type="button"
                  className={effectiveScope === 'project' ? 'active' : ''}
                  onClick={() => setScope('project')}
                >
                  현재 작업
                </button>
              </div>
            )}
            {sessions.length >= 4 && (
              <div className="ai-session-search">
                <Icon name="search" size={12} />
                <input
                  type="search"
                  value={query}
                  placeholder="검색"
                  aria-label="컨텍스트 검색"
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && query) {
                      event.preventDefault();
                      event.stopPropagation();
                      setQuery('');
                    }
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {visibleSessions.length === 0 ? (
        <p className="hint ai-session-empty">
          {query.trim() ? (
            <>
              「{query.trim()}」 검색 결과가 없습니다.{' '}
              <button type="button" className="link-button" onClick={() => setQuery('')}>
                검색 지우기
              </button>
            </>
          ) : effectiveScope === 'project' ? (
            '이 작업에 연결된 컨텍스트가 없습니다.'
          ) : (
            '저장된 컨텍스트가 없습니다.'
          )}
        </p>
      ) : (
        <ul
          className="ai-session-list"
          tabIndex={0}
          role="listbox"
          aria-label="저장된 컨텍스트"
          onKeyDown={onListKeyDown}
        >
          {visibleSessions.map((item) => {
            const liveProjectName = item.projectId
              ? (projects.find((p) => p.id === item.projectId)?.name ?? item.projectName)
              : undefined;
            return (
              <li
                key={item.id}
                role="option"
                aria-selected={item.active}
                className={`ai-session-item ${item.active ? 'active' : ''}`}
                onContextMenu={(event) => onItemContextMenu(event, item)}
              >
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
                    <span className="ai-session-title-line">
                      <span className="ai-session-title">{item.title}</span>
                      <span
                        className={`ai-session-proj ${liveProjectName ? 'bound' : ''}`}
                        title={liveProjectName ? `작업: ${liveProjectName}` : '공통 컨텍스트'}
                      >
                        {liveProjectName ?? '공통'}
                      </span>
                    </span>
                    <small className="ai-session-meta">
                      {formatShortDate(item.updatedAt)} · {item.messageCount}건
                      {item.refCount ? ` · 인용 ${item.refCount}` : ''}
                      {item.totalTokens > 0
                        ? ` · ${formatCompactTokens(item.totalTokens)} tok`
                        : ''}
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
            );
          })}
        </ul>
      )}
    </div>
  );
}
