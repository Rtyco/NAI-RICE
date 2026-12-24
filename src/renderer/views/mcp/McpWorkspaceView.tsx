import { useEffect } from 'react';
import { resolveMcpProjectId, selectMcpProject, useMcpStore } from '../../mcpStore';
import { useStore } from '../../store';
import { McpActivityFeed } from './McpActivityFeed';
import { McpControlBar } from './McpControlBar';
import { McpLeftPanel } from './McpLeftPanel';
import { McpProjectStage } from './McpProjectStage';

export function McpWorkspaceView() {
  const error = useMcpStore((state) => state.status.error);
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
    <section className="mcp-workspace">
      <McpControlBar />
      {error && <div className="missing-banner">⚠ MCP 서버 오류: {error}</div>}
      <div className="mcp-body">
        <McpLeftPanel activeProjectId={activeProjectId} />
        <McpProjectStage projectId={activeProjectId} />
        <McpActivityFeed />
      </div>
    </section>
  );
}
