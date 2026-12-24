import { useRef } from 'react';
import { MCP_CLIENTS } from '../../../core/ai/types';
import { ChainChip, ChecklistChip } from '../../components/ChainChip';
import { TopBarToggle } from '../../components/TopBarToggle';
import { useChainBarFit } from '../../components/useHeaderFit';
import { copyMcpConfig, selectMcpClient, useMcpStore } from '../../mcpStore';
import { setSettingsOpen, useStore } from '../../store';
import { patchSettings } from '../settings/patchSettings';

/** 일반 모드의 설정 줄(`ChainBar`)과 같은 칩 구조·압축 규칙·F9 접기를 그대로 따른다. */
export function McpChainBar({ compact }: { compact?: boolean }) {
  const status = useMcpStore((state) => state.status);
  const selectedClient = useMcpStore((state) => state.selectedClient);
  const mcp = useStore((state) => state.library!.settings.mcp);
  const bar = useRef<HTMLDivElement>(null);
  const className = useChainBarFit(bar, Boolean(compact));

  const patchMcp = (patch: Partial<typeof mcp>) =>
    patchSettings((current) => ({ ...current, mcp: { ...current.mcp, ...patch } }));

  const clientInfo = MCP_CLIENTS.find((item) => item.id === selectedClient) ?? MCP_CLIENTS[0];
  const freeLabel = mcp.freeOnly ? 'Opus 무료만' : '유료 허용';
  const queueLabel = mcp.pauseOnEnqueue ? '일시 중지 대기' : '즉시 실행';
  const writeLabel = mcp.allowWrite ? '쓰기 허용' : '읽기 전용';
  const generateLabel = mcp.allowGenerate ? `최대 ${mcp.maxBatchCount}장` : '생성 차단';
  const endpointLabel = `${status.host}:${status.port}`;

  return (
    <div ref={bar} className={className}>
      <ChecklistChip
        label={{ text: '연결 설정', icon: 'copy' }}
        edit={null}
        pickTitle="연결 설정 복사"
        value={clientInfo.shortLabel}
        checked={[selectedClient]}
        items={MCP_CLIENTS.map((client) => ({
          id: client.id,
          name: client.label,
          hint: client.filename,
          noEdit: true,
        }))}
        onPick={(id) => {
          const client = id as (typeof MCP_CLIENTS)[number]['id'];
          selectMcpClient(client);
          void copyMcpConfig(client);
        }}
      />

      <ChainChip
        label={{ text: '비용', icon: 'shield' }}
        edit={null}
        missing={!mcp.freeOnly}
        value={freeLabel}
      >
        <button
          type="button"
          className="chain-chip-value chain-chip-trigger"
          aria-pressed={mcp.freeOnly}
          onClick={() => patchMcp({ freeOnly: !mcp.freeOnly })}
        >
          <span>{freeLabel}</span>
        </button>
      </ChainChip>

      <ChainChip
        label={{ text: '큐', icon: 'queue' }}
        edit={null}
        missing={!mcp.pauseOnEnqueue}
        value={queueLabel}
      >
        <button
          type="button"
          className="chain-chip-value chain-chip-trigger"
          aria-pressed={mcp.pauseOnEnqueue}
          onClick={() => patchMcp({ pauseOnEnqueue: !mcp.pauseOnEnqueue })}
        >
          <span>{queueLabel}</span>
        </button>
      </ChainChip>

      <ChainChip
        label={{ text: '쓰기', icon: 'edit' }}
        edit={null}
        missing={!mcp.allowWrite}
        value={writeLabel}
      >
        <button
          type="button"
          className="chain-chip-value chain-chip-trigger"
          aria-pressed={mcp.allowWrite}
          onClick={() => patchMcp({ allowWrite: !mcp.allowWrite })}
        >
          <span>{writeLabel}</span>
        </button>
      </ChainChip>

      <ChainChip
        label={{ text: '생성', icon: 'play' }}
        edit={null}
        missing={!mcp.allowGenerate}
        value={generateLabel}
      >
        <button
          type="button"
          className="chain-chip-value chain-chip-trigger"
          aria-pressed={mcp.allowGenerate}
          onClick={() => patchMcp({ allowGenerate: !mcp.allowGenerate })}
        >
          <span>{generateLabel}</span>
        </button>
      </ChainChip>

      <ChainChip label={{ text: '주소', icon: 'mcp' }} edit={null} value={endpointLabel}>
        <button
          type="button"
          className="chain-chip-value chain-chip-trigger"
          onClick={() => setSettingsOpen(true, 'mcp')}
        >
          <span>{endpointLabel}</span>
        </button>
      </ChainChip>

      <TopBarToggle collapsed={Boolean(compact)} />
    </div>
  );
}
