import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { AGENT_PROMPT_STYLE_OPTIONS } from '../../core/ai/agentPrompt';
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
            파일: <code>{card.sourceName}</code> · 형식: {card.format.toUpperCase()}
            {card.creator ? ` · 제작자: ${card.creator}` : ''}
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
              <h4>로어북 ({card.loreEntries.length}개)</h4>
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
            <small>요청 인자</small>
            <pre>{formatArgsPreview(step.args)}</pre>
          </div>
          {step.resultSummary && (
            <div className="agent-step-json">
              <small>실행 결과</small>
              <pre>{step.resultSummary}</pre>
            </div>
          )}
        </div>
      )}

      {isPending && step.status === 'pending' && (
        <div className="agent-step-actions">
          <button
            type="button"
            className="accent with-icon"
            onClick={() => void approveAgentStep(step.id, true)}
          >
            <Icon name="check-square" size={13} /> 승인 및 실행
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
          {step.undone && <span className="hint">실행 취소됨</span>}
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
              <Icon name="folder" size={12} /> 내보낸 폴더 열기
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
  return (
    <article className={`agent-msg role-${message.role}`}>
      <div className="agent-msg-meta">
        <b>{message.role === 'user' ? '나' : 'AI 에이전트'}</b>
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
  const keyStatus = useAgentStore((state) => state.keyStatus);
  const attachedCard = useAgentStore((state) => state.attachedCard);
  const [draft, setDraft] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const feedRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const contextLabel = useMemo(() => {
    if (workspaceMode === 'mcp') return 'MCP 모드';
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
  }, [session.messages, session.pendingApproval, session.running]);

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
    ? { label: 'URL 오류', cls: 'warn', title: endpoint.error }
    : endpoint.trust === 'local'
      ? { label: '로컬 · 학습 없음', cls: 'safe', title: endpoint.notice }
      : endpoint.trust === 'cloud-paid'
        ? {
            label: agent.provider === 'vertex' ? 'Vertex · 학습 제외' : '유료 API',
            cls: 'safe',
            title: endpoint.notice,
          }
        : { label: '무료·라우터 주의', cls: 'warn', title: endpoint.notice };

  const patchAgent = (patch: Partial<typeof agent>) =>
    patchSettings((current) => ({ ...current, agent: { ...current.agent, ...patch } }));

  const submit = () => {
    if (session.running) return;
    if (!draft.trim() && !attachedCard) return;
    const text = draft;
    setDraft('');
    void sendAgentMessage(text);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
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
  const starterPrompts = attachedCard
    ? [
        `첨부한 「${attachedCard.name}」 카드를 분석해 캐릭터 프롬프트와 감정 씬 10종 세트를 만들어 줘.`,
        `「${attachedCard.name}」의 외형·의상 Danbooru 태그만 깔끔하게 정리해 줘.`,
      ]
    : [
        '현재 작업의 씬 목록과 프롬프트 구성에서 개선할 점을 점검해 줘.',
        '현재 캐릭터에 어울리는 표정 씬 8종을 새로 제안해 줘.',
        '내 라이브러리에서 중복되거나 정리할 프리셋·캐릭터가 있는지 확인해 줘.',
      ];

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
          title="새 대화"
          disabled={session.messages.length === 0 && !attachedCard}
          onClick={() => void resetAgent()}
        >
          <Icon name="refresh" size={14} />
        </button>
        <button
          type="button"
          className="icon-button"
          title="AI 에이전트 설정 (큰 화면)"
          onClick={() => void openMcpAgentSettings()}
        >
          <Icon name="settings" size={14} />
        </button>
        <button
          type="button"
          className="icon-button"
          title="AI 에이전트 닫기 (Ctrl+Shift+A)"
          onClick={() => setAgentDrawerOpen(false)}
        >
          <Icon name="close" size={14} />
        </button>
      </header>

      <div className="ai-drawer-subbar">
        <button
          type="button"
          className="ai-model-chip"
          title="모델 · API 설정 열기 (큰 화면)"
          onClick={() => void openMcpAgentSettings()}
        >
          <span>{agent.model || '모델 미지정'}</span>
        </button>
        <label className="ai-context-toggle" title="현재 작업·씬 정보를 참고 데이터로 첨부">
          <input
            type="checkbox"
            checked={agent.includeContext}
            onChange={(event) => patchAgent({ includeContext: event.target.checked })}
          />
          <span>{contextLabel}</span>
        </label>
        {totalTokens > 0 && (
          <small className="ai-token-pill" title="누적 입력 + 출력 토큰">
            {totalTokens.toLocaleString()} tok
          </small>
        )}
      </div>

      <div className="ai-style-strip" aria-label="프롬프트 자연어 제어">
        <label title="캐릭터 프롬프트 자연어 제어">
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
        <label title="씬 프롬프트 자연어 제어">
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
                ? ` · 로어 ${attachedCard.loreEntries.length}개`
                : ''}
            </small>
          </div>
          <div className="ai-risu-actions">
            {attachedCard.portrait && (
              <button
                type="button"
                className="link-button"
                title="카드 이미지를 캐릭터 레퍼런스로 바로 추가"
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
              onClick={detachRisuCard}
            >
              <Icon name="close" size={13} />
            </button>
          </div>
        </div>
      )}

      <div ref={feedRef} className="ai-drawer-feed">
        {session.messages.length === 0 ? (
          <div className="ai-drawer-empty">
            {!ready ? (
              <div className="ai-setup-card">
                <b>API 키 · Vertex AI JSON 또는 로컬 AI를 연결하십시오</b>
                <p>
                  Ollama·LM Studio(로컬), Google Vertex AI 서비스 계정 JSON, 또는
                  OpenAI·Gemini·Anthropic API 키를 설정하면 바로 대화를 시작할 수 있습니다.
                </p>
                <div className="agent-step-actions">
                  <button
                    type="button"
                    className="accent"
                    onClick={() => void openMcpAgentSettings()}
                  >
                    큰 화면에서 설정
                  </button>
                  <button type="button" onClick={() => setSettingsOpen(true, 'agent')}>
                    설정 창 열기
                  </button>
                </div>
              </div>
            ) : (
              <>
                <p className="ai-empty-lead">
                  Cline 방식으로 도구 호출을 단계별로 제안합니다. 쓰기·생성·내보내기는 항상 승인 후
                  실행됩니다.
                </p>
                <div className="ai-starter-list">
                  {starterPrompts.map((prompt) => (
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
              </>
            )}
            <p className="hint ai-drop-hint">
              Risu 캐릭터 카드(<code>.charx</code> · <code>.png</code> · <code>.json</code>)를 이
              패널에 끌어다 놓아 바로 첨부할 수 있습니다.
            </p>
          </div>
        ) : (
          session.messages.map((message) => (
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
              응답 생성 중… ({session.stepCount}/{session.maxSteps}단계)
            </span>
          </div>
        )}
      </div>

      <div className="ai-drawer-composer">
        <textarea
          value={draft}
          rows={3}
          disabled={!ready && !session.running}
          placeholder={
            ready
              ? '요청을 입력하십시오 (Enter 전송 · Shift+Enter 줄 바꿈)'
              : '먼저 우측 상단 설정에서 로컬 AI 또는 API 키를 연결하십시오.'
          }
          onChange={(event) => setDraft(event.target.value)}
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
            title="Risu 캐릭터 카드(.charx · .png · .json) 첨부"
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="portrait" size={13} /> Risu 카드
          </button>
          <label className="ai-auto-read" title="읽기 전용 도구는 승인 없이 바로 실행">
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
              disabled={!ready || (!draft.trim() && !attachedCard)}
              onClick={submit}
            >
              전송
            </button>
          )}
        </div>
      </div>

      {dragOver && (
        <div className="ai-drawer-drop-overlay">
          <b>Risu 캐릭터 카드 놓기</b>
          <span>.charx · .png · .json 카드를 분석해 첨부합니다.</span>
        </div>
      )}
    </aside>
  );
}
