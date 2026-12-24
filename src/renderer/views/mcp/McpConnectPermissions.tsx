import { useEffect, useState } from 'react';
import { MCP_CLIENTS, type McpConfigSnippet } from '../../../core/ai/types';
import { Icon } from '../../components/Icon';
import { Card, NumberField, Toggle } from '../../components/ui';
import { mcpApi } from '../../desktop';
import {
  copyMcpConfig,
  regenerateMcpToken,
  selectMcpClient,
  startMcpServer,
  stopMcpServer,
  useMcpStore,
} from '../../mcpStore';
import { confirmMcpRiskWarning } from '../../mcpWarning';
import { useStore } from '../../store';
import { patchSettings } from '../settings/patchSettings';

/**
 * LM Studio / Cherry Studio 스타일의 연결 설정 · 권한 안전장치 제어판.
 * 생성 칩(ChainChip)과 혼동되지 않도록 명확한 스위치와 위험 배지로 분리한다.
 */
export function McpConnectPermissions() {
  const status = useMcpStore((state) => state.status);
  const busy = useMcpStore((state) => state.busy);
  const selectedClient = useMcpStore((state) => state.selectedClient);
  const mcp = useStore((state) => state.library!.settings.mcp);
  const [preview, setPreview] = useState<McpConfigSnippet>();

  const patchMcp = (patch: Partial<typeof mcp>) =>
    patchSettings((current) => ({ ...current, mcp: { ...current.mcp, ...patch } }));

  useEffect(() => {
    let active = true;
    void mcpApi()
      .mcpConfigPreview(selectedClient)
      .then((snippet) => {
        if (active) setPreview(snippet);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [selectedClient, status.port, status.tokenPreview, status.tokenStored]);

  const applyPort = (port: number) => {
    patchMcp({ port });
    if (status.running && port !== status.port) {
      void startMcpServer(port);
    }
  };

  return (
    <div className="mcp-connect-grid">
      <div className="mcp-connect-col">
        <Card
          title="로컬 서버 상태 · 포트"
          subtitle="이 PC의 127.0.0.1에만 열리며 외부 네트워크에서는 접속할 수 없습니다."
        >
          <div className="mcp-status-row">
            <span className="mcp-kv-status">
              <span
                className={`mcp-dot ${status.running ? 'running' : status.error ? 'error' : ''}`}
              />
              <b>{status.running ? '실행 중' : '중지됨'}</b>
              <code>{status.url}</code>
            </span>
            <button
              type="button"
              className={status.running ? '' : 'accent'}
              disabled={busy}
              onClick={() => void (status.running ? stopMcpServer() : startMcpServer(mcp.port))}
            >
              {status.running ? '서버 중지' : '서버 시작'}
            </button>
          </div>

          <div className="two-column-fields mcp-port-fields">
            <NumberField
              label="포트 (1024–65535)"
              value={mcp.port}
              min={1024}
              max={65535}
              integer
              onChange={applyPort}
            />
            <div className="mcp-token-box">
              <span>인증 토큰</span>
              <div>
                <code>{status.tokenStored ? status.tokenPreview : '첫 시작 시 자동 생성'}</code>
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  onClick={() => void regenerateMcpToken()}
                >
                  재발급
                </button>
              </div>
            </div>
          </div>

          <Toggle
            label="앱을 열 때 로컬 MCP 서버 자동 시작"
            checked={mcp.enabled}
            onChange={(enabled) => patchMcp({ enabled })}
          />
        </Card>

        <Card
          title="AI 클라이언트 연결 설정"
          subtitle="클라이언트를 고른 뒤 설정을 복사해 MCP 설정 파일에 붙여 넣으십시오."
        >
          <div className="mcp-client-pills" role="tablist" aria-label="AI 클라이언트 선택">
            {MCP_CLIENTS.map((client) => (
              <button
                key={client.id}
                type="button"
                role="tab"
                aria-selected={selectedClient === client.id}
                className={selectedClient === client.id ? 'active' : ''}
                onClick={() => selectMcpClient(client.id)}
              >
                {client.shortLabel}
              </button>
            ))}
          </div>

          {preview && (
            <>
              <div className="mcp-snippet-meta">
                <small>{preview.filename}</small>
                <button
                  type="button"
                  className="accent with-icon"
                  onClick={() => void copyMcpConfig(selectedClient)}
                >
                  <Icon name="copy" size={13} /> 설정 복사 (실제 토큰 포함)
                </button>
              </div>
              <pre className="mcp-snippet-box large">{preview.content}</pre>
            </>
          )}
        </Card>
      </div>

      <div className="mcp-connect-col">
        <Card
          title="권한 · 비용 안전장치"
          subtitle="외부 AI 에이전트가 실행할 수 있는 범위와 Anlas 보호 정책을 제어합니다."
        >
          <div className="mcp-guardrail-list">
            <div className={`mcp-guardrail-row ${mcp.freeOnly ? '' : 'warn'}`}>
              <Toggle
                label="Opus 무료 범위만 허용 (≤1024×1024, ≤28 steps)"
                checked={mcp.freeOnly}
                onChange={(freeOnly) => patchMcp({ freeOnly })}
              />
              <span className={`pill ${mcp.freeOnly ? 'safe' : 'warn'}`}>
                {mcp.freeOnly ? 'Anlas 보호' : '유료 허용 주의'}
              </span>
            </div>

            <div className="mcp-guardrail-row">
              <Toggle
                label="큐 등록 전 일시 중지 (사용자 검토 후 실행)"
                checked={mcp.pauseOnEnqueue}
                onChange={(pauseOnEnqueue) => patchMcp({ pauseOnEnqueue })}
              />
              <span className="pill">{mcp.pauseOnEnqueue ? '승인 대기' : '즉시 생성'}</span>
            </div>

            <div className="mcp-guardrail-row">
              <Toggle
                label="라이브러리 쓰기 도구 허용 (작업·캐릭터·씬·조각 수정 6종)"
                checked={mcp.allowWrite}
                onChange={(allowWrite) => patchMcp({ allowWrite })}
              />
              <span className="pill">{mcp.allowWrite ? '허용' : '차단'}</span>
            </div>

            <div className="mcp-guardrail-row">
              <Toggle
                label="이미지 생성 큐 등록 허용 (enqueue_scenes)"
                checked={mcp.allowGenerate}
                onChange={(allowGenerate) => patchMcp({ allowGenerate })}
              />
              <span className="pill">{mcp.allowGenerate ? '허용' : '차단'}</span>
            </div>

            <div className="mcp-batch-limit">
              <NumberField
                label="요청 1회 최대 생성 장수"
                value={mcp.maxBatchCount}
                min={1}
                max={200}
                integer
                suffix="장"
                disabled={!mcp.allowGenerate}
                onChange={(maxBatchCount) => patchMcp({ maxBatchCount })}
              />
            </div>
          </div>
        </Card>

        <Card title="외부 AI 연결 시 주의 사항">
          <div className="mcp-risk-banner">
            <p>
              <b>데이터 학습 위험:</b> 로컬 AI가 아닌 외부 클라우드 AI에 연결하면 프롬프트·캐릭터
              설정·이미지가 서비스 제공자 정책에 따라 학습·수집될 수 있습니다.
            </p>
            <p>
              <b>계정 제한(밴) 위험:</b> NovelAI 자동화·대량 요청 정책에 따라 계정 이용이 제한될 수
              있으므로 Opus 무료 범위·승인 대기·요청 간격 설정을 유지하십시오.
            </p>
            <div>
              <button
                type="button"
                className="link-button"
                onClick={() => void confirmMcpRiskWarning({ force: true })}
              >
                주의 사항 전문 팝업 보기
              </button>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
