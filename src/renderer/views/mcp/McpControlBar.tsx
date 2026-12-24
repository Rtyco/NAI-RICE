import { useRef } from 'react';
import { MCP_CLIENTS } from '../../../core/ai/types';
import { AccountMeter } from '../../components/AccountMeter';
import { Icon } from '../../components/Icon';
import { Menu } from '../../components/ui';
import { useMcpBarFit } from '../../components/useHeaderFit';
import { copyMcpConfig, startMcpServer, stopMcpServer, useMcpStore } from '../../mcpStore';
import { setSettingsOpen, useStore } from '../../store';
import { patchSettings } from '../settings/patchSettings';

export function McpControlBar() {
  const status = useMcpStore((state) => state.status);
  const busy = useMcpStore((state) => state.busy);
  const mcp = useStore((state) => state.library!.settings.mcp);
  const barRef = useRef<HTMLElement>(null);
  useMcpBarFit(barRef);

  const patchMcp = (patch: Partial<typeof mcp>) =>
    patchSettings((current) => ({ ...current, mcp: { ...current.mcp, ...patch } }));

  return (
    <header ref={barRef} className="mcp-header">
      <div className={`mcp-status-pill ${status.running ? 'running' : ''}`}>
        <span className={`mcp-dot ${status.running ? 'running' : status.error ? 'error' : ''}`} />
        <b className="mcp-status-text">{status.running ? '실행 중' : '중지됨'}</b>
        <code className="mcp-endpoint">{status.url}</code>
      </div>

      <button
        type="button"
        className={status.running ? 'with-icon' : 'accent with-icon'}
        disabled={busy}
        title={status.running ? '로컬 MCP 서버 중지' : '로컬 MCP 서버 시작'}
        onClick={() => void (status.running ? stopMcpServer() : startMcpServer(mcp.port))}
      >
        <Icon name={status.running ? 'pause' : 'play'} size={14} />
        <span>{status.running ? '서버 중지' : '서버 시작'}</span>
      </button>

      <Menu
        align="left"
        label={
          <span className="mcp-menu-label">
            <Icon name="copy" size={14} />
            <span className="mcp-bar-label">연결 설정 복사</span>
            <span aria-hidden="true">▾</span>
          </span>
        }
        items={MCP_CLIENTS.map((client) => ({
          label: client.label,
          onSelect: () => void copyMcpConfig(client.id),
        }))}
      />

      <div className="mcp-safety-group" role="group" aria-label="안전 설정">
        <button
          type="button"
          className={`mcp-safety-chip ${mcp.freeOnly ? 'active' : ''}`}
          aria-pressed={mcp.freeOnly}
          title="Opus 무료 범위만 허용"
          onClick={() => patchMcp({ freeOnly: !mcp.freeOnly })}
        >
          <Icon name="shield" size={13} />
          <span className="mcp-chip-text">무료만</span>
        </button>
        <button
          type="button"
          className={`mcp-safety-chip ${mcp.pauseOnEnqueue ? 'active' : ''}`}
          aria-pressed={mcp.pauseOnEnqueue}
          title="생성 큐 등록 시 일시 중지 상태로 대기"
          onClick={() => patchMcp({ pauseOnEnqueue: !mcp.pauseOnEnqueue })}
        >
          <Icon name="pause" size={13} />
          <span className="mcp-chip-text">큐 대기</span>
        </button>
        <button
          type="button"
          className={`mcp-safety-chip ${mcp.allowWrite ? 'active' : 'readonly'}`}
          aria-pressed={mcp.allowWrite}
          title={mcp.allowWrite ? '라이브러리 쓰기 허용' : '읽기 전용'}
          onClick={() => patchMcp({ allowWrite: !mcp.allowWrite })}
        >
          <Icon name="edit" size={13} />
          <span className="mcp-chip-text">{mcp.allowWrite ? '쓰기 허용' : '읽기 전용'}</span>
        </button>
      </div>

      <div className="header-spacer" />
      <AccountMeter />
      <button
        type="button"
        className="with-icon mcp-settings-btn"
        title="MCP 서버 설정"
        onClick={() => setSettingsOpen(true, 'mcp')}
      >
        <Icon name="settings" size={14} />
        <span className="mcp-bar-label">MCP 설정</span>
      </button>
    </header>
  );
}
