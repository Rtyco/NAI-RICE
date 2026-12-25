import { createElement } from 'react';
import { confirmDialog } from './components/dialogStack';
import { McpRiskWarningMessage } from './components/McpRiskWarning';
import { useStore } from './store';
import { patchSettings } from './views/settings/patchSettings';

/** 한 번 실행 중 확인을 눌렀으면 모드 전환 직후 서버 시작에서 같은 창을 두 번 띄우지 않는다. */
let acknowledgedThisSession = false;

export async function confirmMcpRiskWarning(options?: { force?: boolean }): Promise<boolean> {
  const hide = useStore.getState().library?.settings.mcp.hideRiskWarning ?? false;
  if (!options?.force && (hide || acknowledgedThisSession)) return true;

  let skip = false;
  const confirmed = await confirmDialog({
    title: 'AI · MCP 사용 전 주의 사항',
    confirmLabel: '이해하고 계속',
    message: createElement(McpRiskWarningMessage, {
      allowSkip: !hide,
      onSkipChange: (value: boolean) => {
        skip = value;
      },
    }),
  });
  if (!confirmed) return false;
  acknowledgedThisSession = true;
  if (skip) {
    patchSettings((current) => ({
      ...current,
      mcp: { ...current.mcp, hideRiskWarning: true },
    }));
  }
  return true;
}

export function resetMcpRiskSessionAck(): void {
  acknowledgedThisSession = false;
}
