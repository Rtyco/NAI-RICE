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

export function confirmMcpAgentContextWarning(): Promise<boolean> {
  return confirmDialog({
    title: '내장 에이전트 컨텍스트 읽기 허용',
    confirmLabel: '허용',
    danger: true,
    message: createElement(
      'p',
      null,
      '허용하면 연결된 외부 AI 클라이언트가 내장 에이전트의 현재 대화 내용과 인용 항목을 조회할 수 있습니다. 외부 AI 서비스에 대화 내용이 전송되어 학습에 쓰일 수 있으니 필요할 때만 켜고 사용 후 끄십시오.',
    ),
  });
}

export function confirmMcpImageTransferWarning(): Promise<boolean> {
  return confirmDialog({
    title: 'MCP 이미지 외부 전송 허용',
    confirmLabel: '허용',
    danger: true,
    message: createElement(
      'p',
      null,
      '허용하면 연결된 외부 AI 클라이언트가 씬 생성 결과의 축소 이미지를 조회할 수 있습니다. 외부 AI 서비스의 학습·보관 정책에 따라 이미지가 전송될 수 있으니 주의하십시오.',
    ),
  });
}
