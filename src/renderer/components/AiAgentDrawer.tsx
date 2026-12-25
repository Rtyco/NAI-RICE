import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { matchSlashCommands, type AgentSlashCommandDef } from '../../core/ai/agentCommands';
import { AGENT_PROMPT_STYLE_OPTIONS, promptStyleOption } from '../../core/ai/agentPrompt';
import { requiresApiKey, validateAgentEndpointUrl } from '../../core/ai/agentSecurity';
import type {
  AgentMessage,
  AgentPromptStyle,
  AgentToolStep,
  McpActivityKind,
  RisuCardAttachment,
} from '../../core/ai/types';
import {
  addAttachedPortraitAsReference,
  approveAgentStep,
  attachRisuCardFile,
  detachRisuCard,
  openExportFromAgent,
  resetAgent,
  resumeQueueFromAgent,
  runAgentSlashCommand,
  sendAgentMessage,
  stopAgent,
  undoAgentStep,
  useAgentStore,
} from '../agentStore';
import { setAgentDrawerOpen, useLayout, workspaceModeOf } from '../layout';
import { openMcpAgentSettings } from '../mcpStore';
import { setSettingsOpen, useStore } from '../store';
import { patchSettings } from '../views/settings/patchSettings';
import { Modal } from './Dialogs';
import { openDialog } from './dialogStack';
import { Icon } from './Icon';

const KIND_LABEL: Record<McpActivityKind, string> = {
  read: '읽기',
  write: '쓰기',
  generate: '생성',
  export: '내보내기',
  error: '오류',
};

const STEP_STATUS_LABEL: Record<AgentToolStep['status'], string> = {
  pending: '승인 대기',
  running: '실행 중…',
  done: '완료',
  rejected: '거절됨',
  error: '오류',
};

function formatArgsPreview(args: Record<string, unknown>): string {
  try {
    const raw = JSON.stringify(args, null, 2);
    return raw.length > 1600 ? `${raw.slice(0, 1600)}\n…` : raw;
  } catch {
    return String(args);
  }
}

function RisuCardDetailModal({ card, close }: { card: RisuCardAttachment; close: () => void }) {
  return (
    <Modal
      title={`Risu 카드 · ${card.name}`}
      onClose={close}
      wide
      footer={
        <>
          {card.portrait && (
            <button
              type="button"
              className="with-icon"
              onClick={() => void addAttachedPortraitAsReference()}
            >
              <Icon name="portrait" size={14} /> 캐릭터 레퍼런스로 추가
            </button>
          )}
          <button type="button" className="accent" onClick={close}>
            닫기
          </button>
        </>
      }
    >
      <div className="risu-card-modal">
        {card.portrait && (
          <img src={card.portrait.dataUrl} alt={card.name} className="risu-card-modal-img" />
        )}
        <div className="risu-card-modal-meta">
          <p className="hint">
            <code>{card.sourceName}</code> · {card.format.toUpperCase()}
            {card.creator ? ` · ${card.creator}` : ''}
          </p>
          {card.tags.length > 0 && (
            <div className="risu-card-tags">
              {card.tags.map((tag) => (
                <span key={tag} className="pill">
                  {tag}
                </span>
              ))}
            </div>
          )}
          {card.description && (
            <section>
              <h4>외형 · 설명</h4>
              <pre>{card.description}</pre>
            </section>
          )}
          {card.personality && (
            <section>
              <h4>성격</h4>
              <pre>{card.personality}</pre>
            </section>
          )}
          {card.scenario && (
            <section>
              <h4>배경 · 시나리오</h4>
              <pre>{card.scenario}</pre>
            </section>
          )}
          {card.loreEntries.length > 0 && (
            <section>
              <h4>로어북 ({card.loreEntries.length})</h4>
              <ul className="risu-lore-list">
                {card.loreEntries.map((entry, idx) => (
                  <li key={`${entry.name}-${idx}`}>
                    <b>{entry.name}</b>
                    {entry.keys.length > 0 && <small> ({entry.keys.join(', ')})</small>}
                    <p>{entry.content}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </Modal>
  );
}

function ToolStepCard({ step, isPending }: { step: AgentToolStep; isPending: boolean }) {
  const [expanded, setExpanded] = useState(isPending);
  const paused = useStore((state) => state.queue.paused);

  useEffect(() => {
    if (isPending) setExpanded(true);
  }, [isPending]);

  return (
    <div className={`agent-step-card status-${step.status}`}>
      <div className="agent-step-head">
        <span className={`pill kind-${step.kind}`}>{KIND_LABEL[step.kind]}</span>
        <code className="agent-step-tool">{step.tool}</code>
        <span className={`agent-step-status status-${step.status}`}>
          {STEP_STATUS_LABEL[step.status]}
        </span>
        <button
          type="button"
          className="link-button agent-step-toggle"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? '접기' : '상세'}
        </button>
      </div>

      {step.summary && <p className="agent-step-summary">{step.summary}</p>}
      {step.error && <p className="agent-step-error">{step.error}</p>}

      {expanded && (
        <div className="agent-step-details">
          <div className="agent-step-json">
            <small>입력</small>
            <pre>{formatArgsPreview(step.args)}</pre>
          </div>
          {step.resultSummary && (
            <div className="agent-step-json">
              <small>결과</small>
              <pre>{step.resultSummary}</pre>
            </div>
          )}
        </div>
      )}

      {isPending && step.status === 'pending' && step.tool === 'get_open_risu_card' && (
        <p className="agent-step-warn">
          열린 Risu 카드의 설정·로어북이 연결된 AI로 전송됩니다. 본인 제작 카드이거나 제작자 허락을
          확인한 경우에만 승인하십시오.
        </p>
      )}

      {isPending && step.status === 'pending' && (
        <div className="agent-step-actions">
          <button
            type="button"
            className="accent with-icon"
            onClick={() => void approveAgentStep(step.id, true)}
          >
            <Icon name="check-square" size={13} /> 승인
          </button>
          <button
            type="button"
            className="danger-quiet"
            onClick={() => void approveAgentStep(step.id, false)}
          >
            거절
          </button>
        </div>
      )}

      {step.status === 'done' && (
        <div className="agent-step-actions">
          {step.undoable && step.activityId && !step.undone && (
            <button
              type="button"
              className="link-button with-icon"
              onClick={() => void undoAgentStep(step.activityId!)}
            >
              <Icon name="undo" size={12} /> 실행 취소
            </button>
          )}
          {step.undone && <span className="hint">취소됨</span>}
          {step.enqueuedCount !== undefined && step.enqueuedCount > 0 && paused && (
            <button
              type="button"
              className="accent with-icon"
              onClick={() => void resumeQueueFromAgent()}
            >
              <Icon name="resume" size={12} /> 큐 재개 ({step.enqueuedCount}장)
            </button>
          )}
          {step.exportPath && (
            <button
              type="button"
              className="link-button with-icon"
              onClick={() => void openExportFromAgent(step.exportPath!)}
            >
              <Icon name="folder" size={12} /> 폴더 열기
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function MessageItem({
  message,
  pendingStepId,
}: {
  message: AgentMessage;
  pendingStepId?: string;
}) {
  const roleLabel =
    message.role === 'user' ? '나' : message.role === 'system' ? '시스템' : 'AI 에이전트';
  return (
    <article className={`agent-msg role-${message.role}`}>
      <div className="agent-msg-meta">
        <b>{roleLabel}</b>
        {message.cardName && <span className="pill">{message.cardName}</span>}
        {message.usage && (
          <small className="agent-msg-usage">
            {message.usage.inputTokens.toLocaleString()} /{' '}
            {message.usage.outputTokens.toLocaleString()} tok
          </small>
        )}
      </div>
      {message.text && <div className="agent-msg-text">{message.text}</div>}
      {message.error && <div className="agent-msg-error">{message.error}</div>}
      {message.steps && message.steps.length > 0 && (
        <div className="agent-step-list">
          {message.steps.map((step) => (
            <ToolStepCard key={step.id} step={step} isPending={step.id === pendingStepId} />
          ))}
        </div>
      )}
    </article>
  );
}

export function AiAgentDrawer() {
  const agent = useStore((state) => state.library?.settings.agent);
  const library = useStore((state) => state.library);
  const view = useStore((state) => state.view);
  const detailEmotionId = useStore((state) => state.detailEmotionId);
  const workspaceMode = useLayout(workspaceModeOf);
  const session = useAgentStore((state) => state.session);
  const localMessages = useAgentStore((state) => state.localMessages);
  const keyStatus = useAgentStore((state) => state.keyStatus);
  const attachedCard = useAgentStore((state) => state.attachedCard);
  const [draft, setDraft] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [styleOpen, setStyleOpen] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const feedRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const feedMessages = useMemo(() => {
    if (!localMessages.length) return session.messages;
    return [...session.messages, ...localMessages].sort((a, b) =>
      a.timestamp.localeCompare(b.timestamp),
    );
  }, [session.messages, localMessages]);

  const slashMatches = useMemo(
    () => (slashDismissed ? [] : matchSlashCommands(draft)),
    [draft, slashDismissed],
  );
  const clampedSlashIndex = slashMatches.length ? Math.min(slashIndex, slashMatches.length - 1) : 0;

  const contextLabel = useMemo(() => {
    if (workspaceMode === 'mcp') return 'AI · MCP';
    if (view.kind === 'free') return '자유 생성';
    if (view.kind === 'project') {
      const project = library?.projects.find((item) => item.id === view.projectId);
      const emotion = detailEmotionId
        ? library?.emotionSets
            .find((item) => item.id === project?.emotionSetId)
            ?.emotions.find((item) => item.id === detailEmotionId)
        : undefined;
      if (project) return emotion ? `${project.name} › ${emotion.name}` : project.name;
    }
    if (view.kind === 'library') {
      const items = (library?.[view.section] ?? []) as Array<{ id: string; name: string }>;
      const item = items.find((entry) => entry.id === view.itemId);
      if (item) return item.name;
    }
    return '현재 화면';
  }, [workspaceMode, view, detailEmotionId, library]);

  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [feedMessages, session.pendingApproval, session.running]);

  if (!agent) return null;

  const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
  const needsKey = requiresApiKey(agent.provider, agent.baseUrl);
  const hasKey = keyStatus.stored[agent.provider];
  const ready =
    endpoint.ok &&
    Boolean(agent.model.trim()) &&
    (!needsKey || hasKey) &&
    (agent.provider !== 'vertex' ||
      agent.vertexAuthMode === 'api-key' ||
      Boolean(agent.vertexProject.trim() || keyStatus.vertexAccount?.projectId));

  const trustBadge = !endpoint.ok
    ? { label: '오류', cls: 'warn', title: endpoint.error }
    : endpoint.trust === 'local'
      ? { label: '로컬', cls: 'safe', title: endpoint.notice }
      : endpoint.trust === 'cloud-paid'
        ? {
            label: agent.provider === 'vertex' ? 'Vertex' : '유료',
            cls: 'safe',
            title: endpoint.notice,
          }
        : { label: '주의', cls: 'warn', title: endpoint.notice };

  const patchAgent = (patch: Partial<typeof agent>) =>
    patchSettings((current) => ({ ...current, agent: { ...current.agent, ...patch } }));

  const submit = () => {
    if (session.running) return;
    const trimmed = draft.trim();
    if (!trimmed && !attachedCard) return;
    setDraft('');
    setSlashDismissed(false);
    setSlashIndex(0);
    if (trimmed.startsWith('/')) {
      void runAgentSlashCommand(trimmed, contextLabel);
      return;
    }
    if (!ready) return;
    void sendAgentMessage(draft);
  };

  const applySlashCommand = (cmd: AgentSlashCommandDef, executeImmediate: boolean) => {
    if (executeImmediate && !cmd.args) {
      setDraft('');
      setSlashDismissed(false);
      setSlashIndex(0);
      void runAgentSlashCommand(cmd.name, contextLabel);
      return;
    }
    setDraft(cmd.insertText);
    setSlashDismissed(true);
    setSlashIndex(0);
    composerRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashMatches.length > 0 && !event.nativeEvent.isComposing) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSlashIndex((value) => (value + 1) % slashMatches.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSlashIndex((value) => (value - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setSlashDismissed(true);
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        applySlashCommand(slashMatches[clampedSlashIndex], false);
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        const picked = slashMatches[clampedSlashIndex];
        const exact =
          draft.trim().toLowerCase() === picked.name ||
          (picked.aliases?.includes(draft.trim().toLowerCase()) ?? false);
        if (!exact) {
          event.preventDefault();
          applySlashCommand(picked, true);
          return;
        }
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    setDragOver(true);
  };

  const onDragLeave = (event: DragEvent<HTMLElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragOver(false);
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    const file = event.dataTransfer.files[0];
    if (file) void attachRisuCardFile(file);
  };

  const totalTokens = session.totalUsage.inputTokens + session.totalUsage.outputTokens;
  const charStyleLabel = promptStyleOption(agent.characterPromptStyle).shortLabel;
  const sceneStyleLabel = promptStyleOption(agent.scenePromptStyle).shortLabel;
  const cardPrompts = attachedCard
    ? [
        `「${attachedCard.name}」 카드로 캐릭터 프롬프트와 씬 10종 세트를 만들어 줘.`,
        `「${attachedCard.name}」의 외형·의상 Danbooru 태그를 정리해 줘.`,
      ]
    : [];

  return (
    <aside
      className={`ai-agent-drawer ${dragOver ? 'drag-over' : ''}`}
      aria-label="AI 에이전트"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <header className="ai-drawer-head">
        <Icon name="agent" size={15} />
        <b>AI 에이전트</b>
        <span className={`pill ${trustBadge.cls}`} title={trustBadge.title}>
          {trustBadge.label}
        </span>
        <div className="header-spacer" />
        <button
          type="button"
          className="icon-button"
          title="새 대화 (/clear)"
          aria-label="새 대화"
          disabled={feedMessages.length === 0 && !attachedCard}
          onClick={() => void resetAgent()}
        >
          <Icon name="refresh" size={14} />
        </button>
        <button
          type="button"
          className="icon-button"
          title="AI 에이전트 설정"
          aria-label="AI 에이전트 설정"
          onClick={() => void openMcpAgentSettings()}
        >
          <Icon name="settings" size={14} />
        </button>
        <button
          type="button"
          className="icon-button"
          title="닫기 (Ctrl+Shift+A)"
          aria-label="닫기"
          onClick={() => setAgentDrawerOpen(false)}
        >
          <Icon name="close" size={14} />
        </button>
      </header>

      <div className="ai-drawer-subbar">
        <button
          type="button"
          className="ai-model-chip"
          title="모델 설정"
          onClick={() => void openMcpAgentSettings()}
        >
          <span>{agent.model || '모델 미지정'}</span>
        </button>
        <label className="ai-context-toggle" title="현재 화면 참고">
          <input
            type="checkbox"
            checked={agent.includeContext}
            onChange={(event) => patchAgent({ includeContext: event.target.checked })}
          />
          <span>{contextLabel}</span>
        </label>
        <button
          type="button"
          className={`ai-style-trigger ${styleOpen ? 'active' : ''}`}
          aria-expanded={styleOpen}
          title={`자연어 제어 · 캐릭터 ${charStyleLabel} / 씬 ${sceneStyleLabel}`}
          onClick={() => setStyleOpen((open) => !open)}
        >
          스타일 ▾
        </button>
        {totalTokens > 0 && (
          <small className="ai-token-pill" title="누적 토큰">
            {totalTokens.toLocaleString()} tok
          </small>
        )}
      </div>

      {styleOpen && (
        <div className="ai-style-popover" role="group" aria-label="자연어 제어">
          <label>
            <span>캐릭터</span>
            <select
              value={agent.characterPromptStyle}
              onChange={(event) =>
                patchAgent({ characterPromptStyle: event.target.value as AgentPromptStyle })
              }
            >
              {AGENT_PROMPT_STYLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.shortLabel}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>씬</span>
            <select
              value={agent.scenePromptStyle}
              onChange={(event) =>
                patchAgent({ scenePromptStyle: event.target.value as AgentPromptStyle })
              }
            >
              {AGENT_PROMPT_STYLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.shortLabel}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {attachedCard && (
        <div className="ai-risu-card-bar">
          {attachedCard.portrait && (
            <img
              src={attachedCard.portrait.dataUrl}
              alt={attachedCard.name}
              className="ai-risu-thumb"
            />
          )}
          <div className="ai-risu-info">
            <b>{attachedCard.name}</b>
            <small>
              {attachedCard.format.toUpperCase()}
              {attachedCard.loreEntries.length > 0
                ? ` · 로어 ${attachedCard.loreEntries.length}`
                : ''}
            </small>
          </div>
          <div className="ai-risu-actions">
            {attachedCard.portrait && (
              <button
                type="button"
                className="link-button"
                title="캐릭터 레퍼런스로 추가"
                onClick={() => void addAttachedPortraitAsReference()}
              >
                레퍼런스
              </button>
            )}
            <button
              type="button"
              className="link-button"
              onClick={() =>
                void openDialog((close) => (
                  <RisuCardDetailModal card={attachedCard} close={close} />
                ))
              }
            >
              보기
            </button>
            <button
              type="button"
              className="icon-button"
              title="첨부 해제"
              aria-label="첨부 해제"
              onClick={detachRisuCard}
            >
              <Icon name="close" size={13} />
            </button>
          </div>
        </div>
      )}

      <div ref={feedRef} className="ai-drawer-feed">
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
            ) : cardPrompts.length > 0 ? (
              <div className="ai-starter-list">
                {cardPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="ai-starter-btn"
                    onClick={() => void sendAgentMessage(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            ) : (
              <p className="hint ai-empty-quiet">요청 또는 /명령어를 입력하십시오.</p>
            )}
          </div>
        ) : (
          feedMessages.map((message) => (
            <MessageItem
              key={message.id}
              message={message}
              pendingStepId={session.pendingApproval?.stepId}
            />
          ))
        )}

        {session.running && !session.pendingApproval && (
          <div className="ai-running-indicator">
            <span className="mcp-dot running" />
            <span>
              응답 중… ({session.stepCount}/{session.maxSteps})
            </span>
          </div>
        )}
      </div>

      <div className="ai-drawer-composer">
        {slashMatches.length > 0 && (
          <div className="ai-slash-menu" role="listbox" aria-label="슬래시 명령어">
            {slashMatches.map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={idx === clampedSlashIndex}
                className={`ai-slash-item ${idx === clampedSlashIndex ? 'active' : ''}`}
                onMouseMove={() => idx !== clampedSlashIndex && setSlashIndex(idx)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applySlashCommand(cmd, true);
                }}
              >
                <code>
                  {cmd.name}
                  {cmd.args ? ` ${cmd.args}` : ''}
                </code>
                <span>{cmd.label}</span>
              </button>
            ))}
          </div>
        )}
        <textarea
          ref={composerRef}
          value={draft}
          rows={3}
          disabled={session.running}
          placeholder={ready ? '메시지 또는 /명령어 입력…' : '설정 필요 (/help · /model 사용 가능)'}
          onChange={(event) => {
            setDraft(event.target.value);
            setSlashDismissed(false);
            setSlashIndex(0);
          }}
          onKeyDown={onKeyDown}
        />
        <div className="ai-composer-bar">
          <input
            ref={fileInputRef}
            type="file"
            accept=".charx,.png,.json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void attachRisuCardFile(file);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            className="link-button with-icon"
            title="Risu 카드 첨부"
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="portrait" size={13} /> Risu 카드
          </button>
          <label className="ai-auto-read" title="읽기 자동 승인">
            <input
              type="checkbox"
              checked={agent.autoApproveRead}
              onChange={(event) => patchAgent({ autoApproveRead: event.target.checked })}
            />
            <span>읽기 자동</span>
          </label>
          <div className="header-spacer" />
          {session.running ? (
            <button
              type="button"
              className="danger-quiet with-icon"
              onClick={() => void stopAgent()}
            >
              <Icon name="close" size={13} /> 중지
            </button>
          ) : (
            <button
              type="button"
              className="accent"
              disabled={
                !draft.trim().startsWith('/') && (!ready || (!draft.trim() && !attachedCard))
              }
              onClick={submit}
            >
              전송
            </button>
          )}
        </div>
      </div>

      {dragOver && (
        <div className="ai-drawer-drop-overlay">
          <b>Risu 카드 놓기</b>
          <span>.charx · .png · .json</span>
        </div>
      )}
    </aside>
  );
}
