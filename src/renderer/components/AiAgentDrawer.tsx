import { useAgentViewport } from './agent/useAgentViewport';
import { appCapabilities } from '../desktop';
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import {
  AGENT_SLASH_COMMANDS,
  matchSlashCommands,
  type AgentSlashCommandDef,
} from '../../core/ai/agentCommands';
import {
  extractMentionQuery,
  formatMentionBlock,
  mentionKindLabel,
  searchMentionCandidates,
  type AgentMentionCandidate,
} from '../../core/ai/agentMentions';
import { estimateTextTokens, formatCompactTokens } from '../../core/ai/agentMetrics';
import {
  AGENT_PROMPT_STYLE_OPTIONS,
  promptStyleOption,
  TAG_VALIDATION_OPTIONS,
  tagValidationOption,
} from '../../core/ai/agentPrompt';
import { requiresApiKey, validateAgentEndpointUrl } from '../../core/ai/agentSecurity';
import type {
  AgentContextRefItem,
  AgentPromptStyle,
  McpSettings,
  TagValidationMode,
} from '../../core/ai/types';
import {
  addAttachedMention,
  addAttachedPortraitAsReference,
  attachRisuCardFile,
  continueAgentRun,
  createAgentSession,
  detachRisuCard,
  refreshAgentSessions,
  removeAttachedMention,
  runAgentSlashCommand,
  sendAgentMessage,
  stopAgent,
  useAgentStore,
} from '../agentStore';
import { setAgentDrawerOpen, useLayout, workspaceModeOf } from '../layout';
import { openMcpAgentSettings } from '../mcpStore';
import { flushSaves, setSettingsOpen, useStore } from '../store';
import { patchSettings } from '../views/settings/patchSettings';
import { AgentSuggestions } from './agent/AgentSuggestions';
import { AgentAutoApprovePopover } from './agent/AgentAutoApprovePopover';
import { AgentMessageItem } from './agent/AgentMessageItem';
import { RisuCardDetailModal } from './agent/AgentModals';
import { AgentPlanCard } from './agent/AgentPlanCard';
import { AgentMetricsBar } from './AgentMetricsBar';
import { AgentReferencesPopover } from './AgentReferencesPopover';
import { AgentSessionMenu } from './AgentSessionMenu';
import { openDialog } from './dialogStack';
import { Icon } from './Icon';

export function AiAgentDrawer({ open = true }: { open?: boolean }) {
  const agent = useStore((state) => state.library?.settings.agent);
  const mcp = useStore((state) => state.library?.settings.mcp);
  const library = useStore((state) => state.library);
  const view = useStore((state) => state.view);
  const detailEmotionId = useStore((state) => state.detailEmotionId);
  const workspaceMode = useLayout(workspaceModeOf);
  const widthClass = useLayout((state) => state.widthClass);
  const session = useAgentStore((state) => state.session);
  const sessions = useAgentStore((state) => state.sessions);
  const localMessages = useAgentStore((state) => state.localMessages);
  const keyStatus = useAgentStore((state) => state.keyStatus);
  const attachedCard = useAgentStore((state) => state.attachedCard);
  const attachedMentions = useAgentStore((state) => state.attachedMentions);

  const [draft, setDraft] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [openPopover, setOpenPopover] = useState<
    'none' | 'style' | 'metrics' | 'history' | 'refs' | 'auto'
  >('none');
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);

  const narrowOverlay = open && (widthClass === 'narrow' || widthClass === 'phone');
  const drawer = useAgentViewport(narrowOverlay);
  const feedRef = useRef<HTMLDivElement>(null);
  const lastMessage = session.messages.at(-1);
  const resumable = !session.running && lastMessage?.canContinue ? lastMessage.id : undefined;
  const waiting =
    narrowOverlay && Boolean(session.pendingApproval || session.pendingPlan || resumable);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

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

  const slashMatches = useMemo(
    () => (slashDismissed ? [] : matchSlashCommands(draft)),
    [draft, slashDismissed],
  );
  const clampedSlashIndex = slashMatches.length ? Math.min(slashIndex, slashMatches.length - 1) : 0;

  const activeMention = useMemo(
    () =>
      mentionDismissed || slashMatches.length > 0 ? null : extractMentionQuery(draft, cursorPos),
    [draft, cursorPos, mentionDismissed, slashMatches.length],
  );
  const mentionCandidates = useMemo(
    () => (activeMention && library ? searchMentionCandidates(library, activeMention.query) : []),
    [activeMention, library],
  );
  const clampedMentionIndex = mentionCandidates.length
    ? Math.min(mentionIndex, mentionCandidates.length - 1)
    : 0;

  const draftTokensEstimate = useMemo(() => {
    const trimmed = draft.trim();
    if (!trimmed && !attachedMentions.length && !attachedCard) return 0;
    let total = estimateTextTokens(trimmed);
    if (library && attachedMentions.length) {
      total += estimateTextTokens(formatMentionBlock(library, attachedMentions));
    }
    if (attachedCard) {
      const cardChars =
        attachedCard.description.length +
        attachedCard.personality.length +
        attachedCard.scenario.length +
        attachedCard.loreEntries.reduce((sum, entry) => sum + entry.content.length, 0);
      total += Math.max(80, Math.round(cardChars / 2.6));
    }
    return total;
  }, [draft, attachedMentions, attachedCard, library]);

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
    if (el) el.scrollTop = waiting ? 0 : el.scrollHeight;
  }, [waiting, feedMessages.length, session.pendingApproval, session.pendingPlan, session.running]);

  useEffect(() => {
    if (!narrowOverlay) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('.modal-backdrop, .context-menu, .menu-popup')) return;
      if (openPopover !== 'none') {
        setOpenPopover('none');
        return;
      }
      setAgentDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [narrowOverlay, openPopover]);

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

  const patchAgent = (patch: Partial<typeof agent>, flush = false) => {
    patchSettings((current) => ({ ...current, agent: { ...current.agent, ...patch } }));
    if (flush) void flushSaves();
  };

  const patchMcp = (patch: Partial<McpSettings>) =>
    patchSettings((current) => ({ ...current, mcp: { ...current.mcp, ...patch } }));

  const togglePopover = (target: 'style' | 'metrics' | 'history' | 'refs' | 'auto') => {
    setOpenPopover((current) => {
      const next = current === target ? 'none' : target;
      if (next === 'history') void refreshAgentSessions();
      return next;
    });
  };

  const autoCategories = [
    agent.autoApproveRead ? '읽기' : null,
    agent.allowWrite && agent.autoApproveWrite ? '쓰기' : null,
    agent.allowGenerate && agent.autoApproveGenerate ? '생성' : null,
    agent.allowExport && agent.autoApproveExport ? '내보내기' : null,
  ].filter((item): item is string => Boolean(item));
  const allowedCategoryCount =
    1 + (agent.allowWrite ? 1 : 0) + (agent.allowGenerate ? 1 : 0) + (agent.allowExport ? 1 : 0);
  const autoApproveElevated =
    (agent.allowWrite && agent.autoApproveWrite) ||
    (agent.allowGenerate && agent.autoApproveGenerate) ||
    (agent.allowExport && agent.autoApproveExport);
  const autoApproveSummary =
    autoCategories.length === 0
      ? '자동: 꺼짐'
      : autoCategories.length === allowedCategoryCount && allowedCategoryCount >= 2
        ? '자동: 전체'
        : autoCategories.length <= 2
          ? `자동: ${autoCategories.join('·')}`
          : `자동: ${autoCategories.length}/${allowedCategoryCount}`;

  const pendingRefs: AgentContextRefItem[] = [];
  if (agent.includeContext) {
    const viewedProject =
      view.kind === 'project'
        ? library?.projects.find((item) => item.id === view.projectId)
        : undefined;
    pendingRefs.push({
      key: 'pending:screen',
      source: 'screen',
      ...(viewedProject ? { targetKind: 'project' as const, targetId: viewedProject.id } : {}),
      label: contextLabel,
      detail: '자동 참고',
      approxTokens: 40,
      pending: true,
    });
  }
  if (agent.customInstructions.trim()) {
    pendingRefs.push({
      key: 'pending:custom-rule',
      source: 'custom-rule',
      targetKind: 'settings',
      label: '사용자 커스텀 지침',
      approxTokens: estimateTextTokens(agent.customInstructions.trim()),
      pending: true,
    });
  }
  if (attachedCard) {
    const cardChars =
      attachedCard.description.length +
      attachedCard.personality.length +
      attachedCard.scenario.length +
      attachedCard.loreEntries.reduce((sum, entry) => sum + entry.content.length, 0);
    pendingRefs.push({
      key: `pending:card:${attachedCard.sourceName}`,
      source: 'card',
      label: attachedCard.name,
      detail: attachedCard.sourceName,
      approxTokens: Math.max(80, Math.round(cardChars / 2.6)),
      pending: true,
    });
  }
  for (const mention of attachedMentions) {
    const tok = library ? estimateTextTokens(formatMentionBlock(library, [mention])) : 60;
    pendingRefs.push({
      key: `pending:mention:${mention.kind}:${mention.id}`,
      source: 'mention',
      targetKind: mention.kind,
      targetId: mention.id,
      label: mention.label,
      detail: mentionKindLabel(mention.kind),
      approxTokens: tok,
      pending: true,
    });
  }
  const activeRefs = session.activeReferences ?? [];
  const totalRefCount = pendingRefs.length + activeRefs.length;
  const liveSessionProject = session.projectId
    ? (library?.projects.find((item) => item.id === session.projectId)?.name ?? session.projectName)
    : undefined;

  const submit = () => {
    if (session.running) return;
    const trimmed = draft.trim();
    if (!trimmed && !attachedCard) return;
    setDraft('');
    setCursorPos(0);
    setSlashDismissed(false);
    setSlashIndex(0);
    setMentionDismissed(false);
    setMentionIndex(0);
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
      setCursorPos(0);
      setSlashDismissed(false);
      setSlashIndex(0);
      void runAgentSlashCommand(cmd.name, contextLabel);
      return;
    }
    setDraft(cmd.insertText);
    setCursorPos(cmd.insertText.length);
    setSlashDismissed(true);
    setSlashIndex(0);
    composerRef.current?.focus();
  };

  const applyMentionCandidate = (candidate: AgentMentionCandidate) => {
    if (!activeMention) return;
    addAttachedMention({ kind: candidate.kind, id: candidate.id, label: candidate.label });
    const replacement = `@${candidate.label} `;
    const nextDraft =
      draft.slice(0, activeMention.start) + replacement + draft.slice(activeMention.end);
    const nextCursor = activeMention.start + replacement.length;
    setDraft(nextDraft);
    setCursorPos(nextCursor);
    setMentionDismissed(true);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionCandidates.length > 0 && !event.nativeEvent.isComposing) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMentionIndex((v) => (v + 1) % mentionCandidates.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMentionIndex((v) => (v - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMentionDismissed(true);
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault();
        applyMentionCandidate(mentionCandidates[clampedMentionIndex]);
        return;
      }
    }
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

  const insertIntoComposer = (text: string) => {
    setDraft(text);
    setCursorPos(text.length);
    setSlashDismissed(true);
    setSlashIndex(0);
    setMentionDismissed(true);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(text.length, text.length);
    });
  };

  const charStyleLabel = promptStyleOption(agent.characterPromptStyle).shortLabel;
  const sceneStyleLabel = promptStyleOption(agent.scenePromptStyle).shortLabel;
  const tagValidation = mcp?.tagValidation ?? 'warn';
  const tagValLabel = tagValidationOption(tagValidation).shortLabel;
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

  const shownPopover = open ? openPopover : 'none';

  return (
    <>
      {narrowOverlay && (
        <div
          className="ai-drawer-backdrop"
          aria-hidden="true"
          onClick={() => setAgentDrawerOpen(false)}
        />
      )}
      <aside
        ref={drawer}
        className={`ai-agent-drawer ${open ? 'open' : 'closed'} ${dragOver ? 'drag-over' : ''}`}
        aria-label="AI 에이전트"
        aria-hidden={!open}
        inert={!open}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <header className="ai-drawer-head">
          <Icon name="agent" size={15} />
          <button
            type="button"
            className="ai-session-head-btn"
            title={`컨텍스트 전환 · ${session.sessionTitle || '새 대화'}${liveSessionProject ? ` (작업: ${liveSessionProject})` : ' (공통)'}`}
            onClick={() => togglePopover('history')}
          >
            <b>
              {session.sessionTitle && session.sessionTitle !== '새 대화'
                ? session.sessionTitle
                : 'AI 에이전트'}
            </b>
            {liveSessionProject && <span className="ai-head-proj">{liveSessionProject}</span>}
          </button>
          <span className={`pill ${trustBadge.cls}`} title={trustBadge.title}>
            {trustBadge.label}
          </span>
          <div className="header-spacer" />
          <button
            type="button"
            className={`icon-button ${shownPopover === 'history' ? 'active' : ''}`}
            title={`컨텍스트 목록 (${sessions.length})`}
            aria-label="컨텍스트 목록"
            aria-expanded={shownPopover === 'history'}
            onClick={() => togglePopover('history')}
          >
            <Icon name="history" size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            title="새 컨텍스트"
            aria-label="새 컨텍스트"
            disabled={session.running}
            onClick={() => void createAgentSession({ bindCurrentProject: view.kind === 'project' })}
          >
            <Icon name="plus" size={14} />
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

        {shownPopover === 'history' && (
          <AgentSessionMenu
            sessions={sessions}
            running={session.running}
            hasMessages={session.messages.length > 0}
            onClose={() => setOpenPopover('none')}
          />
        )}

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
            className={`ai-style-trigger ${shownPopover === 'refs' ? 'active' : ''}`}
            aria-expanded={shownPopover === 'refs'}
            title="인용 중인 콘텐츠"
            onClick={() => togglePopover('refs')}
          >
            인용 {totalRefCount}
          </button>
          <button
            type="button"
            className={`ai-style-trigger ${shownPopover === 'style' ? 'active' : ''}`}
            aria-expanded={shownPopover === 'style'}
            title={`프롬프트 제어 · 캐릭터 ${charStyleLabel} / 씬 ${sceneStyleLabel} / 사전 ${tagValLabel}`}
            onClick={() => togglePopover('style')}
          >
            스타일 ▾
          </button>
        </div>

        {shownPopover === 'refs' && (
          <AgentReferencesPopover
            sessionId={session.sessionId}
            sessionProjectId={session.projectId}
            sessionProjectName={session.projectName}
            pendingRefs={pendingRefs}
            activeRefs={activeRefs}
            onToggleIncludeContext={() => patchAgent({ includeContext: !agent.includeContext })}
            onOpenAttachedCard={() => {
              if (!attachedCard) return;
              void openDialog((close) => <RisuCardDetailModal card={attachedCard} close={close} />);
            }}
            onClose={() => setOpenPopover('none')}
          />
        )}

        {shownPopover === 'style' && (
          <div className="ai-style-popover" role="group" aria-label="프롬프트 제어">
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
            <label className="full">
              <span>사전</span>
              <select
                value={tagValidation}
                onChange={(event) =>
                  patchMcp({ tagValidation: event.target.value as TagValidationMode })
                }
              >
                {TAG_VALIDATION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {((session.conversationTurns ?? 0) > 0 || session.running) && (
          <AgentMetricsBar
            metrics={session.metrics}
            running={session.running}
            hasConversation={(session.conversationTurns ?? 0) > 0}
            open={shownPopover === 'metrics'}
            onToggle={() => togglePopover('metrics')}
          />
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

        <div className="ai-drawer-composer">
          {shownPopover === 'auto' && (
            <AgentAutoApprovePopover
              agent={agent}
              onPatch={patchAgent}
              onClose={() => setOpenPopover('none')}
            />
          )}

          <AgentSuggestions
            label="슬래시 명령어"
            items={slashMatches}
            active={clampedSlashIndex}
            onHighlight={setSlashIndex}
            onChoose={(cmd) => applySlashCommand(cmd, true)}
          />
          <AgentSuggestions
            label="항목 참조"
            items={mentionCandidates}
            active={clampedMentionIndex}
            onHighlight={setMentionIndex}
            onChoose={applyMentionCandidate}
          />

          {attachedMentions.length > 0 && (
            <div className="ai-mention-chips">
              {attachedMentions.map((ref) => (
                <span key={`${ref.kind}-${ref.id}`} className="ai-mention-chip">
                  <small>{mentionKindLabel(ref.kind)}</small>
                  <span>{ref.label}</span>
                  <button
                    type="button"
                    title="참조 제거"
                    aria-label={`${ref.label} 참조 제거`}
                    onClick={() => removeAttachedMention(ref.kind, ref.id)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          <textarea
            ref={composerRef}
            value={draft}
            rows={3}
            disabled={session.running}
            placeholder={
              ready ? '메시지, @항목, /명령어 입력…' : '설정 필요 (/help · /model 사용 가능)'
            }
            onChange={(event) => {
              setDraft(event.target.value);
              setCursorPos(event.target.selectionStart ?? event.target.value.length);
              setSlashDismissed(false);
              setSlashIndex(0);
              setMentionDismissed(false);
              setMentionIndex(0);
            }}
            onClick={(event) => setCursorPos(event.currentTarget.selectionStart ?? 0)}
            onKeyUp={(event) => setCursorPos(event.currentTarget.selectionStart ?? 0)}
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
              <Icon name="card" size={13} /> Risu 카드
            </button>
            {appCapabilities().runtime !== 'web' && (
              <button
                type="button"
                className={`ai-auto-trigger with-icon ${shownPopover === 'auto' ? 'active' : ''} ${autoApproveElevated ? 'has-elevated' : ''}`}
                aria-expanded={shownPopover === 'auto'}
                title="자동 승인 설정"
                onClick={() => togglePopover('auto')}
              >
                <Icon name="shield" size={12} />
                <span>{autoApproveSummary}</span>
              </button>
            )}
            <button
              type="button"
              className={`ai-plan-toggle ${agent.planMode ? 'active' : ''}`}
              aria-pressed={agent.planMode}
              title="단계 선택 계획 모드 (/plan)"
              onClick={() => patchAgent({ planMode: !agent.planMode }, true)}
            >
              계획{agent.planMode ? ' 켬' : ''}
            </button>
            <div className="header-spacer" />
            {draftTokensEstimate > 0 && !session.running && (
              <small className="ai-draft-tok" title="예상 입력 토큰">
                ~{formatCompactTokens(draftTokensEstimate)} tok
              </small>
            )}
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
    </>
  );
}
