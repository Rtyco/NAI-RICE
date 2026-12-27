import { useEffect, useMemo, useRef } from 'react';
import { AGENT_SLASH_COMMANDS } from '../../../core/ai/agentCommands';
import type { AgentSessionState, RisuCardAttachment } from '../../../core/ai/types';
import { continueAgentRun, useAgentStore } from '../../agentStore';
import { openMcpAgentSettings } from '../../mcpStore';
import { setSettingsOpen } from '../../store';
import { AgentMessageItem } from './AgentMessageItem';
import { AgentPlanCard } from './AgentPlanCard';

export function AgentFeed({
  session,
  narrowOverlay,
  ready,
  attachedCard,
  insertIntoComposer,
}: {
  session: AgentSessionState;
  narrowOverlay: boolean;
  ready: boolean;
  attachedCard?: RisuCardAttachment;
  insertIntoComposer: (text: string) => void;
}) {
  const draft = useAgentStore((s) => s.draft);
  const localMessages = useAgentStore((state) => state.localMessages);
  const feedRef = useRef<HTMLDivElement>(null);
  const lastMessage = session.messages.at(-1);
  const resumable = !session.running && lastMessage?.canContinue ? lastMessage.id : undefined;
  const waiting =
    narrowOverlay && Boolean(session.pendingApproval || session.pendingPlan || resumable);
  const localIds = useMemo(() => new Set(localMessages.map((m) => m.id)), [localMessages]);
  const sessionIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    session.messages.forEach((m, idx) => map.set(m.id, idx));
    return map;
  }, [session.messages]);

  const feedMessages = useMemo(() => {
    if (!localMessages.length) return session.messages;
    return [...session.messages, ...localMessages].sort((a, b) =>
      a.timestamp.localeCompare(b.timestamp),
    );
  }, [session.messages, localMessages]);

  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = waiting ? 0 : el.scrollHeight;
  }, [waiting, feedMessages.length, session.pendingApproval, session.pendingPlan, session.running]);

  useEffect(() => {
    const el = feedRef.current;
    if (draft && el && el.scrollHeight - el.clientHeight - el.scrollTop < 120)
      el.scrollTop = el.scrollHeight;
  }, [draft]);
  const cacheActive =
    session.metrics?.cache.status === 'hit' || session.metrics?.cache.status === 'write';
  const starterExamples = attachedCard
    ? [
        `/plan 「${attachedCard.name}」 카드로 캐릭터 시트 · 씬 모음 · 작업까지 구성해 줘`,
        `「${attachedCard.name}」의 외형 · 의상 Danbooru 태그를 정리해 줘`,
      ]
    : [
        '/plan 새 캐릭터와 씬 모음 · 작업까지 한 번에 만들어 줘',
        '/plan 새 캐릭터 + 로어북 + Risu 카드 초안까지 만들어 줘',
        '현재 작업 씬 프롬프트의 중복 · 상충 태그를 정리해 줘',
      ];

  return (
    <div ref={feedRef} className={`ai-drawer-feed${waiting ? ' waiting' : ''}`}>
      <div className="ai-feed-thread">
        {feedMessages.length === 0 ? (
          <div className="ai-drawer-empty">
            {!ready ? (
              <div className="ai-setup-card">
                <b>API 또는 로컬 AI를 연결하십시오.</b>
                <div className="agent-step-actions">
                  <button
                    type="button"
                    className="accent"
                    onClick={() => void openMcpAgentSettings()}
                  >
                    설정 열기
                  </button>
                  <button type="button" onClick={() => setSettingsOpen(true, 'agent')}>
                    설정 창
                  </button>
                </div>
              </div>
            ) : (
              <>
                <section className="ai-empty-section">
                  <span className="ai-empty-label">
                    {attachedCard ? `「${attachedCard.name}」 예시 요청` : '예시 요청'}
                  </span>
                  <div className="ai-starter-list">
                    {starterExamples.map((example) => (
                      <button
                        key={example}
                        type="button"
                        className="ai-starter-btn"
                        title="입력창에 채우기"
                        onClick={() => insertIntoComposer(example)}
                      >
                        {example}
                      </button>
                    ))}
                  </div>
                </section>
                <section className="ai-empty-section">
                  <span className="ai-empty-label">명령어</span>
                  <div className="ai-cmd-grid">
                    {AGENT_SLASH_COMMANDS.map((cmd) => (
                      <button
                        key={cmd.id}
                        type="button"
                        className="ai-cmd-chip"
                        title={`${cmd.name}${cmd.args ? ` ${cmd.args}` : ''} 입력`}
                        onClick={() => insertIntoComposer(cmd.insertText)}
                      >
                        <code>{cmd.name}</code>
                        <span>{cmd.label}</span>
                      </button>
                    ))}
                  </div>
                </section>
              </>
            )}
          </div>
        ) : (
          feedMessages.map((message, idx) => {
            const prev = idx > 0 ? feedMessages[idx - 1] : undefined;
            const showCutoff = Boolean(prev?.compacted && !message.compacted);
            return (
              <div key={message.id} className="agent-msg-wrap">
                {showCutoff && (
                  <div className="ai-context-cutoff" role="separator">
                    <span>이전 대화는 압축됨</span>
                  </div>
                )}
                <AgentMessageItem
                  message={message}
                  isLocal={localIds.has(message.id)}
                  running={session.running}
                  cacheActive={cacheActive}
                  sessionMessages={session.messages}
                  sessionIndex={sessionIndexMap.get(message.id) ?? -1}
                  pendingStepId={session.pendingApproval?.stepId}
                />
              </div>
            );
          })
        )}

        {resumable && (
          <div className="agent-step-actions">
            <button
              type="button"
              className="accent"
              disabled={!ready}
              onClick={() => void continueAgentRun(resumable)}
            >
              계속 진행
            </button>
          </div>
        )}
        {session.pendingPlan && (
          <AgentPlanCard key={session.pendingPlan.planId} plan={session.pendingPlan} />
        )}

        {session.responseId && draft && <div className="agent-msg-text">{draft}</div>}
        {session.running && !session.pendingApproval && !session.pendingPlan && (
          <div className="ai-running-indicator">
            <span className="mcp-dot running" />
            <span>
              응답 중… ({session.stepCount}/{session.maxSteps || '무제한'})
              {session.activePlan ? ` · ${session.activePlan.stageLabel}` : ''}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
