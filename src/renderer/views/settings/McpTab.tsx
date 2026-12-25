import { MCP_CLIENTS } from '../../../core/ai/types';
import { Icon } from '../../components/Icon';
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
import { confirmRisuCardAiWarning } from '../../risuWarning';
import { setSettingsOpen, useLibrary } from '../../store';
import { patchSettings } from './patchSettings';

const RISU_TOOLS = new Set(['get_open_risu_card', 'update_open_risu_card', 'add_risu_asset']);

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
              토큰: {status.tokenStored ? <code>{status.tokenPreview}</code> : '미발급'}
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
        <Toggle
          label="Opus 무료 범위만 허용"
          checked={mcp.freeOnly}
          onChange={(freeOnly) => patch({ freeOnly })}
        />
        <Toggle
          label="큐 등록 시 일시 중지"
          checked={mcp.pauseOnEnqueue}
          onChange={(pauseOnEnqueue) => patch({ pauseOnEnqueue })}
        />
        <Toggle
          label="라이브러리 쓰기 허용"
          checked={mcp.allowWrite}
          onChange={(allowWrite) => patch({ allowWrite })}
        />
        <Toggle
          label="생성 큐 등록 허용"
          checked={mcp.allowGenerate}
          onChange={(allowGenerate) =>
            patch({
              allowGenerate,
              ...(allowGenerate
                ? { disabledTools: mcp.disabledTools.filter((t) => t !== 'enqueue_scenes') }
                : {}),
            })
          }
        />
        <Toggle
          label="열린 Risu 카드 읽기 허용"
          checked={mcp.allowRisuCardRead}
          onChange={(allowRisuCardRead) => {
            if (!allowRisuCardRead) {
              patch({ allowRisuCardRead: false });
              return;
            }
            void confirmRisuCardAiWarning({ channel: 'mcp', force: true }).then((ok) => {
              if (ok) {
                patch({
                  allowRisuCardRead: true,
                  disabledTools: mcp.disabledTools.filter((t) => !RISU_TOOLS.has(t)),
                });
              }
            });
          }}
        />
        <div className="two-column-fields">
          <NumberField
            label="1회 최대 생성 수"
            value={mcp.maxBatchCount}
            min={1}
            max={200}
            integer
            suffix="장"
            onChange={(maxBatchCount) => patch({ maxBatchCount })}
          />
        </div>
      </Card>
    </>
  );
}
