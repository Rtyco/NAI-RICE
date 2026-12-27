import { MCP_CLIENTS } from '../../../core/ai/types';
import { Icon } from '../../components/Icon';
import { McpGuardrailsSection } from '../../components/McpGuardrailsSection';
import { Card, NumberField, Toggle } from '../../components/ui';
import { setWorkspaceMode } from '../../layout';
import {
  copyMcpConfig,
  regenerateMcpToken,
  setMcpTab,
  startMcpServer,
  stopMcpServer,
  useMcpStore,
} from '../../mcpStore';
import { confirmMcpRiskWarning, resetMcpRiskSessionAck } from '../../mcpWarning';
import { setSettingsOpen, useLibrary } from '../../store';
import { patchSettings } from './patchSettings';

export function McpTab() {
  const mcp = useLibrary().settings.mcp;
  const status = useMcpStore((state) => state.status);
  const busy = useMcpStore((state) => state.busy);

  const patch = (value: Partial<typeof mcp>) =>
    patchSettings((current) => ({ ...current, mcp: { ...current.mcp, ...value } }));

  const portChanged = status.running && status.port !== mcp.port;

  return (
    <>
      <Card
        title="주의 사항"
        actions={
          <button
            type="button"
            className="with-icon"
            onClick={() => void confirmMcpRiskWarning({ force: true })}
          >
            <Icon name="shield" size={14} /> 전문 보기
          </button>
        }
      >
        <div className="mcp-risk-banner">
          <p>
            <b>외부 AI 학습 위험:</b> 로컬 AI가 아닌 외부 AI에 연결하면 프롬프트·설정이 서비스
            정책에 따라 학습에 쓰일 수 있습니다.
          </p>
          <p>
            <b>계정 · API 제한 위험:</b> 연결한 외부 AI 서비스·API와 NovelAI 양쪽 모두 정책 위반 시
            계정 또는 API 이용이 제한될 수 있습니다.
          </p>
        </div>
        <Toggle
          label="MCP 진입 · 시작 시 경고 표시"
          checked={!mcp.hideRiskWarning}
          onChange={(show) => {
            if (show) resetMcpRiskSessionAck();
            patch({ hideRiskWarning: !show });
          }}
        />
      </Card>

      <Card
        title="로컬 MCP 서버"
        subtitle={status.running ? `실행 중 · ${status.url}` : '중지됨'}
        actions={
          <div className="agent-card-actions">
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setSettingsOpen(false);
                setWorkspaceMode('mcp');
                setMcpTab('connect');
              }}
            >
              큰 화면에서 열기
            </button>
            <button
              type="button"
              className={status.running ? 'with-icon' : 'accent with-icon'}
              disabled={busy}
              onClick={() => void (status.running ? stopMcpServer() : startMcpServer(mcp.port))}
            >
              <Icon name={status.running ? 'pause' : 'play'} size={14} />
              <span>{status.running ? '중지' : '시작'}</span>
            </button>
          </div>
        }
      >
        <Toggle
          label="앱 시작 시 자동 실행"
          checked={mcp.enabled}
          onChange={(enabled) => {
            if (!enabled) {
              patch({ enabled: false });
              return;
            }
            void confirmMcpRiskWarning().then((ok) => {
              if (!ok) return;
              patch({ enabled: true });
              if (!status.running) void startMcpServer(mcp.port);
            });
          }}
        />
        <div className="two-column-fields">
          <NumberField
            label="포트"
            value={mcp.port}
            min={1024}
            max={65535}
            integer
            onChange={(port) => patch({ port })}
          />
          <div className="mcp-settings-inline">
            <span className="mcp-token-info">
              토큰:{' '}
              {status.tokenUnreadable ? (
                '읽기 실패'
              ) : status.tokenStored ? (
                <code>{status.tokenPreview}</code>
              ) : (
                '미발급'
              )}
            </span>
            <div className="mcp-settings-buttons">
              {portChanged && (
                <button
                  type="button"
                  className="accent"
                  disabled={busy}
                  onClick={() => void startMcpServer(mcp.port)}
                >
                  새 포트로 재시작
                </button>
              )}
              <button
                type="button"
                className="with-icon"
                disabled={busy}
                onClick={() => void regenerateMcpToken()}
              >
                <Icon name="refresh" size={13} /> 재발급
              </button>
            </div>
          </div>
        </div>
        {status.tokenUnreadable && (
          <p className="field-error">
            저장된 MCP 토큰을 읽을 수 없습니다. 보안 저장소를 확인하거나 토큰을 재발급하십시오.
          </p>
        )}
        {status.error && <p className="field-error">{status.error}</p>}
      </Card>

      <Card title="설정 복사">
        <div className="mcp-copy-grid">
          {MCP_CLIENTS.map((client) => (
            <button
              key={client.id}
              type="button"
              className="with-icon"
              onClick={() => void copyMcpConfig(client.id)}
            >
              <Icon name="copy" size={14} />
              <span>{client.label}</span>
            </button>
          ))}
        </div>
      </Card>

      <Card title="권한 · 비용 제한">
        <McpGuardrailsSection mcp={mcp} onPatch={patch} variant="settings" />
      </Card>
    </>
  );
}
