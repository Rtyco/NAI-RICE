import { useEffect } from 'react';
import { PanelResizer } from '../../components/PanelResizer';
import { historyShownOf, promptPanelStageOf, useLayout } from '../../layout';
import { resolveMcpProjectId, selectMcpProject, useMcpStore } from '../../mcpStore';
import { useStore } from '../../store';
import { McpActivityFeed } from './McpActivityFeed';
import { McpLeftPanel } from './McpLeftPanel';
import { McpProjectStage } from './McpProjectStage';

/** 일반 모드의 `PromptPanelLayout`과 같은 3열(왼쪽 F7 · 가운데 · 오른쪽 F8) 리사이즈/접기 구조를 쓴다. */
export function McpWorkspaceView() {
  const leftStage = useLayout(promptPanelStageOf);
  const rightCollapsed = useLayout((state) => !historyShownOf(state));
  const selectedProjectId = useMcpStore((state) => state.selectedProjectId);
  const projects = useStore((state) => state.library!.projects);

  const activeProjectId =
    selectedProjectId && projects.some((item) => item.id === selectedProjectId)
      ? selectedProjectId
      : resolveMcpProjectId();

  useEffect(() => {
    if (activeProjectId && activeProjectId !== selectedProjectId) {
      selectMcpProject(activeProjectId);
    }
  }, [activeProjectId, selectedProjectId]);

  return (
    <div
      className={`prompt-panel-view mcp-workspace-view panel-${leftStage} ${rightCollapsed ? 'history-collapsed' : ''}`}
    >
      <McpLeftPanel />
      {leftStage === 'open' && <PanelResizer panel="prompt-panel" />}
      <McpProjectStage projectId={activeProjectId} />
      <McpActivityFeed />
      {!rightCollapsed && <PanelResizer panel="mcp-activity" />}
    </div>
  );
}
