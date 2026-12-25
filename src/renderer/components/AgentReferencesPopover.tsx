import { formatCompactTokens } from '../../core/ai/agentMetrics';
import type { AgentContextRefItem, AgentContextRefSource } from '../../core/ai/types';
import { detachRisuCard, linkAgentSessionProject, removeAttachedMention } from '../agentStore';
import { setWorkspaceMode } from '../layout';
import { openMcpAgentSettings, setAiStudioSection } from '../mcpStore';
import { openLibrary, openProject, useStore } from '../store';
import { Icon } from './Icon';

const SOURCE_LABEL: Record<AgentContextRefSource, string> = {
  screen: '화면',
  card: '카드',
  mention: '멘션',
  tool: '도구',
  'custom-rule': '지침',
};

function navigateToRef(ref: AgentContextRefItem, onClose: () => void): void {
  if (!ref.targetKind) return;
  if (ref.targetKind === 'project' && ref.targetId) {
    setWorkspaceMode('normal');
    openProject(ref.targetId);
    onClose();
    return;
  }
  if (ref.targetKind === 'character' && ref.targetId) {
    setWorkspaceMode('normal');
    openLibrary('characters', ref.targetId);
    onClose();
    return;
  }
  if (ref.targetKind === 'emotionSet' && ref.targetId) {
    setWorkspaceMode('normal');
    openLibrary('emotionSets', ref.targetId);
    onClose();
    return;
  }
  if (ref.targetKind === 'pieceSet' && ref.targetId) {
    setWorkspaceMode('normal');
    openLibrary('pieceSets', ref.targetId);
    onClose();
    return;
  }
  if (ref.targetKind === 'risu') {
    setWorkspaceMode('mcp');
    setAiStudioSection('risu');
    onClose();
    return;
  }
  if (ref.targetKind === 'settings') {
    void openMcpAgentSettings();
    onClose();
  }
}

export function AgentReferencesPopover({
  sessionId,
  sessionProjectId,
  sessionProjectName,
  pendingRefs,
  activeRefs,
  onToggleIncludeContext,
  onOpenAttachedCard,
  onClose,
}: {
  sessionId?: string;
  sessionProjectId?: string;
  sessionProjectName?: string;
  pendingRefs: AgentContextRefItem[];
  activeRefs: AgentContextRefItem[];
  onToggleIncludeContext: () => void;
  onOpenAttachedCard: () => void;
  onClose: () => void;
}) {
  const view = useStore((state) => state.view);
  const projects = useStore((state) => state.library?.projects ?? []);
  const currentViewedProject =
    view.kind === 'project' ? projects.find((item) => item.id === view.projectId) : undefined;
  const linkedProject = sessionProjectId
    ? projects.find((item) => item.id === sessionProjectId)
    : undefined;

  return (
    <div className="ai-refs-popover" role="region" aria-label="인용 중인 콘텐츠">
      <div className="ai-refs-head">
        <b>연결 작업</b>
        <div className="ai-refs-head-actions">
          {currentViewedProject && currentViewedProject.id !== sessionProjectId && (
            <button
              type="button"
              className="link-button"
              onClick={() =>
                void linkAgentSessionProject(sessionId, {
                  id: currentViewedProject.id,
                  name: currentViewedProject.name,
                })
              }
            >
              현재 작업 연결
            </button>
          )}
          {sessionProjectId && (
            <button
              type="button"
              className="link-button"
              onClick={() => void linkAgentSessionProject(sessionId, undefined)}
            >
              연결 해제
            </button>
          )}
        </div>
      </div>

      <div className="ai-refs-project-row">
        {sessionProjectId ? (
          <button
            type="button"
            className="ai-ref-link"
            disabled={!linkedProject}
            onClick={() => {
              if (!linkedProject) return;
              setWorkspaceMode('normal');
              openProject(linkedProject.id);
              onClose();
            }}
          >
            <Icon name="project" size={12} />
            <span>{linkedProject?.name ?? sessionProjectName ?? sessionProjectId}</span>
          </button>
        ) : (
          <span className="hint">공통 (특정 작업에 연결되지 않음)</span>
        )}
      </div>

      <section className="ai-refs-section">
        <div className="ai-refs-sec-head">
          <b>다음 전송에 포함</b>
          <small>{pendingRefs.length}</small>
        </div>
        {pendingRefs.length > 0 ? (
          <ul className="ai-refs-list">
            {pendingRefs.map((ref) => {
              const clickable = Boolean(ref.targetKind) || ref.source === 'card';
              return (
                <li key={ref.key} className="ai-ref-row">
                  <span className={`pill ai-ref-badge src-${ref.source}`}>
                    {SOURCE_LABEL[ref.source]}
                  </span>
                  <button
                    type="button"
                    className="ai-ref-main"
                    disabled={!clickable}
                    onClick={() => {
                      if (ref.source === 'card') {
                        onOpenAttachedCard();
                      } else {
                        navigateToRef(ref, onClose);
                      }
                    }}
                  >
                    <span>{ref.label}</span>
                    {ref.detail && <small>{ref.detail}</small>}
                  </button>
                  {ref.approxTokens !== undefined && ref.approxTokens > 0 && (
                    <small className="ai-ref-tok">~{formatCompactTokens(ref.approxTokens)}</small>
                  )}
                  {ref.source === 'screen' && (
                    <button
                      type="button"
                      className="icon-button"
                      title="현재 화면 참고 끄기"
                      aria-label="현재 화면 참고 끄기"
                      onClick={onToggleIncludeContext}
                    >
                      <Icon name="close" size={11} />
                    </button>
                  )}
                  {ref.source === 'card' && (
                    <button
                      type="button"
                      className="icon-button"
                      title="첨부 해제"
                      aria-label="첨부 해제"
                      onClick={detachRisuCard}
                    >
                      <Icon name="close" size={11} />
                    </button>
                  )}
                  {ref.source === 'mention' && ref.targetKind && ref.targetId && (
                    <button
                      type="button"
                      className="icon-button"
                      title="참조 제거"
                      aria-label="참조 제거"
                      onClick={() =>
                        removeAttachedMention(
                          ref.targetKind as Parameters<typeof removeAttachedMention>[0],
                          ref.targetId!,
                        )
                      }
                    >
                      <Icon name="close" size={11} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="hint ai-refs-empty">대기 중인 첨부·참고 항목이 없습니다.</p>
        )}
      </section>

      <section className="ai-refs-section">
        <div className="ai-refs-sec-head">
          <b>대화 컨텍스트에 인용 중</b>
          <small>{activeRefs.length}</small>
        </div>
        {activeRefs.length > 0 ? (
          <ul className="ai-refs-list">
            {activeRefs.map((ref) => {
              const clickable = Boolean(
                ref.targetKind &&
                (ref.targetKind === 'risu' || ref.targetKind === 'settings' || ref.targetId),
              );
              return (
                <li key={ref.key} className="ai-ref-row">
                  <span className={`pill ai-ref-badge src-${ref.source}`}>
                    {SOURCE_LABEL[ref.source]}
                  </span>
                  <button
                    type="button"
                    className="ai-ref-main"
                    disabled={!clickable}
                    onClick={() => navigateToRef(ref, onClose)}
                  >
                    <span>{ref.label}</span>
                    {ref.detail && <small>{ref.detail}</small>}
                  </button>
                  {ref.approxTokens !== undefined && ref.approxTokens > 0 && (
                    <small className="ai-ref-tok">~{formatCompactTokens(ref.approxTokens)}</small>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="hint ai-refs-empty">대화 중 인용된 항목이 없습니다.</p>
        )}
      </section>
    </div>
  );
}
