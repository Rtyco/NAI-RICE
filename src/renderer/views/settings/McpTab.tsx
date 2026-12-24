import { MCP_CLIENTS } from '../../../core/ai/types';
import { Icon } from '../../components/Icon';
import { Card, NumberField, Toggle } from '../../components/ui';
import {
  copyMcpConfig,
  regenerateMcpToken,
  startMcpServer,
  stopMcpServer,
  useMcpStore,
} from '../../mcpStore';
import { confirmMcpRiskWarning, resetMcpRiskSessionAck } from '../../mcpWarning';
import { useLibrary } from '../../store';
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
            <Icon name="shield" size={14} /> 주의 사항 보기
          </button>
        }
      >
        <div className="mcp-risk-banner">
          <p>
            <b>외부 AI 학습 위험:</b> 로컬 AI가 아닌 외부 AI에 MCP를 연결하면 프롬프트·캐릭터
            설정·이미지 썸네일이 해당 서비스 정책에 따라 학습에 쓰일 수 있습니다.
          </p>
          <p>
            <b>계정 이용 제한(밴) 위험:</b> MCP에 연결한 외부 AI 서비스·API(구독 계정·API 키)와
            NovelAI 양쪽 모두, 약관·콘텐츠 정책 위반이나 자동·반복 요청으로 계정 또는 API 이용이
            제한될 수 있습니다.
          </p>
        </div>
        <Toggle
          label="MCP 모드 진입·서버 시작 시 주의 사항 경고 표시"
          checked={!mcp.hideRiskWarning}
          onChange={(show) => {
            if (show) resetMcpRiskSessionAck();
            patch({ hideRiskWarning: !show });
          }}
        />
      </Card>

      <Card
        title="로컬 MCP 서버 (127.0.0.1)"
        subtitle={status.running ? `실행 중 · ${status.url}` : '중지됨'}
        actions={
          <button
            type="button"
            className={status.running ? 'with-icon' : 'accent with-icon'}
            disabled={busy}
            onClick={() => void (status.running ? stopMcpServer() : startMcpServer(mcp.port))}
          >
            <Icon name={status.running ? 'pause' : 'play'} size={14} />
            <span>{status.running ? '서버 중지' : '서버 시작'}</span>
          </button>
        }
      >
        <Toggle
          label="앱 시작 시 로컬 MCP 서버 자동 실행"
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
              인증 토큰: {status.tokenStored ? <code>{status.tokenPreview}</code> : '미발급'}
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
                <Icon name="refresh" size={13} /> 토큰 재발급
              </button>
            </div>
          </div>
        </div>
        {status.error && <p className="hint error-text">{status.error}</p>}
        <p className="hint">
          로컬 주소(127.0.0.1)에서만 연결을 받으며 Bearer 토큰으로 인증합니다. NovelAI 토큰은 MCP
          도구에 노출되지 않습니다.
        </p>
      </Card>

      <Card title="클라이언트 연결 설정 복사">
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

      <Card title="안전 설정">
        <Toggle
          label="Opus 무료 범위만 허용"
          checked={mcp.freeOnly}
          onChange={(freeOnly) => patch({ freeOnly })}
        />
        <Toggle
          label="생성 큐 등록 시 일시 중지 상태로 대기"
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
          onChange={(allowGenerate) => patch({ allowGenerate })}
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
