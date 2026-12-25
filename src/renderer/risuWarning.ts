import { createElement } from 'react';
import { validateAgentEndpointUrl } from '../core/ai/agentSecurity';
import { openDialog } from './components/dialogStack';
import {
  RisuAiWarningModal,
  RisuLocalOpenNoticeModal,
  type RisuAiWarningChannel,
} from './components/RisuCardWarningModal';
import { useMcpStore } from './mcpStore';
import { useStore } from './store';

/** 같은 실행 세션에서 이미 확인한 카드는 중복 확인을 건너뛴다(새 카드 첨부 시 다시 확인). */
const confirmedCardKeys = new Set<string>();
let localOpenNoticed = false;

type RisuAiWarningOptions = {
  channel: RisuAiWarningChannel;
  cardName?: string;
  sourceName?: string;
  force?: boolean;
};

function cardSessionKey(channel: RisuAiWarningChannel, cardName?: string, sourceName?: string) {
  if (!cardName && !sourceName) return undefined;
  return `${channel}::${cardName ?? ''}::${sourceName ?? ''}`;
}

/**
 * AI 에이전트 첨부 또는 MCP Risu 카드 읽기 허용 시 표시하는 강한 경고(체크박스 필수).
 * 같은 세션에서 이미 확인한 동일 카드는 다시 묻지 않는다.
 */
export async function confirmRisuCardAiWarning(options: RisuAiWarningOptions): Promise<boolean> {
  const key = cardSessionKey(options.channel, options.cardName, options.sourceName);
  if (!options.force && key && confirmedCardKeys.has(key)) return true;

  const agent = useStore.getState().library?.settings.agent;
  const endpoint = agent ? validateAgentEndpointUrl(agent.provider, agent.baseUrl) : null;
  const isLocalAgent = Boolean(endpoint?.ok && endpoint.trust === 'local');

  let confirmed = false;
  await openDialog((close) =>
    createElement(RisuAiWarningModal, {
      channel: options.channel,
      cardName: options.cardName,
      sourceName: options.sourceName,
      isLocalAgent,
      onDecision: (ok: boolean) => {
        confirmed = ok;
        close();
      },
    }),
  );

  if (confirmed && key) confirmedCardKeys.add(key);
  return confirmed;
}

/**
 * Risu 카드 워크스페이스에서 카드를 열 때 호출한다.
 * MCP 서버가 실행 중이고 열린 카드 읽기가 허용된 상태면 즉시 외부 AI가 읽을 수 있으므로 강한 경고를 띄우고,
 * 그 외 단순 로컬 열기는 세션당 1회만 가볍게 안내한다.
 */
export async function confirmRisuWorkspaceOpen(sourceName?: string): Promise<boolean> {
  const mcpRunning = useMcpStore.getState().status.running;
  const allowMcpCardRead = useStore.getState().library?.settings.mcp.allowRisuCardRead ?? false;
  if (mcpRunning && allowMcpCardRead) {
    return confirmRisuCardAiWarning({
      channel: 'mcp',
      sourceName,
      force: !sourceName,
    });
  }

  if (localOpenNoticed) return true;

  let confirmed = false;
  await openDialog((close) =>
    createElement(RisuLocalOpenNoticeModal, {
      sourceName,
      onDecision: (ok: boolean) => {
        confirmed = ok;
        close();
      },
    }),
  );
  if (confirmed) localOpenNoticed = true;
  return confirmed;
}
