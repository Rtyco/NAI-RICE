import { useEffect, useState } from 'react';
import {
  MCP_CLIENTS,
  type McpClientInstallStatus,
  type McpClientLinkState,
  type McpConfigSnippet,
} from '../../../core/ai/types';
import { Icon } from '../../components/Icon';
import { Card, NumberField, Toggle } from '../../components/ui';
import { mcpApi } from '../../desktop';
import {
  connectMcpClient,
  copyMcpConfig,
  disconnectMcpClient,
  refreshMcpClients,
  regenerateMcpToken,
  selectMcpClient,
  setMcpTab,
  startMcpServer,
  stopMcpServer,
  useMcpStore,
} from '../../mcpStore';
import { confirmMcpRiskWarning } from '../../mcpWarning';
import { confirmRisuCardAiWarning } from '../../risuWarning';
import { useStore } from '../../store';
import { patchSettings } from '../settings/patchSettings';

const RISU_TOOLS = new Set(['get_open_risu_card', 'update_open_risu_card', 'add_risu_asset']);

const STATE_LABEL: Record<McpClientLinkState, string> = {
  connected: '연결됨',
  outdated: '갱신 필요',
  'not-connected': '미연결',
  'invalid-file': '파일 오류',
};

export function McpConnectPermissions() {
  const status = useMcpStore((state) => state.status);
  const busy = useMcpStore((state) => state.busy);
  const selectedClient = useMcpStore((state) => state.selectedClient);
  const clientStatuses = useMcpStore((state) => state.clientStatuses);
  const mcp = useStore((state) => state.library!.settings.mcp);
  const saveState = useStore((state) => state.saveState);
  const [preview, setPreview] = useState<McpConfigSnippet>();

  const patchMcp = (patch: Partial<typeof mcp>) =>
    patchSettings((current) => ({ ...current, mcp: { ...current.mcp, ...patch } }));

  useEffect(() => {
    if (saveState === 'saving') return;
    void refreshMcpClients();
  }, [status.port, status.tokenPreview, status.running, mcp.port, saveState]);

  useEffect(() => {
    if (saveState === 'saving') return;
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
  }, [selectedClient, status.port, status.tokenPreview, status.tokenStored, mcp.port, saveState]);

  const applyPort = (port: number) => {
    patchMcp({ port });
    if (status.running && port !== status.port) {
      void startMcpServer(port);
    } else {
      void refreshMcpClients();
    }
  };

  const renderClientRow = (item: McpClientInstallStatus) => (
    <div key={item.client} className={`mcp-client-row state-${item.state}`}>
      <div className="mcp-client-info">
        <div className="mcp-client-title">
          <b>{item.label}</b>
          <span
            className={`pill ${
              item.state === 'connected'
                ? 'safe'
                : item.state === 'outdated' || item.state === 'invalid-file'
                  ? 'warn'
                  : ''
            }`}
          >
            {STATE_LABEL[item.state]}
          </span>
          {item.detected && item.state === 'not-connected' && (
            <small className="mcp-detected-tag">설치됨</small>
          )}
        </div>
        <code className="mcp-client-path" title={item.configPath}>
          {item.configPath}
        </code>
        {item.error && <small className="mcp-client-error">{item.error}</small>}
      </div>
      <div className="mcp-client-btns">
        {item.state === 'invalid-file' ? (
          <button
            type="button"
            className="with-icon"
            onClick={() => {
              selectMcpClient(item.client);
              void copyMcpConfig(item.client);
            }}
          >
            <Icon name="copy" size={12} /> 수동 복사
          </button>
        ) : (
          <>
            {item.state !== 'connected' && (
              <button
                type="button"
                className="accent"
                disabled={busy}
                onClick={() => void connectMcpClient(item.client)}
              >
                {item.state === 'outdated' ? '갱신' : '자동 연결'}
              </button>
            )}
            {(item.state === 'connected' || item.state === 'outdated') && (
              <button
                type="button"
                className="link-button danger"
                disabled={busy}
                onClick={() => void disconnectMcpClient(item.client)}
              >
                해제
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );

  return (
    <div className="mcp-connect-grid">
      <div className="mcp-connect-col">
        <Card
          title="클라이언트 자동 연결"
          actions={
            <button type="button" className="link-button" onClick={() => void refreshMcpClients()}>
              새로 고침
            </button>
          }
        >
          <div className="mcp-client-list">{clientStatuses.map(renderClientRow)}</div>

          <div className="mcp-connect-caveats">
            <b>주의 사항</b>
            <ul>
              <li>
                연결·해제 후 해당 AI 앱을 <b>새로고침 또는 재시작</b>하십시오(Claude Desktop은
                트레이 종료 후 재실행).
              </li>
              <li>
                수정 전 원본은 같은 폴더에 <code>.nai-rice.bak</code>으로 백업되며, JSON 문법 오류가
                있는 파일은 덮어쓰지 않습니다.
              </li>
              <li>포트 변경 또는 토큰 재발급 후에는 설정을 다시 갱신하십시오.</li>
              <li>
                Claude Desktop은 <code>npx mcp-remote</code> 실행에 Node.js가 필요합니다.
              </li>
            </ul>
          </div>
        </Card>

        <Card title="로컬 MCP 서버">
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
              {status.running ? '중지' : '시작'}
            </button>
          </div>

          <div className="two-column-fields mcp-port-fields">
            <NumberField
              label="포트"
              value={mcp.port}
              min={1024}
              max={65535}
              integer
              onChange={applyPort}
            />
            <div className="mcp-token-box">
              <span>인증 토큰</span>
              <div>
                <code>{status.tokenStored ? status.tokenPreview : '미발급'}</code>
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
            label="앱 시작 시 자동 실행"
            checked={mcp.enabled}
            onChange={(enabled) => patchMcp({ enabled })}
          />
        </Card>
      </div>

      <div className="mcp-connect-col">
        <Card title="권한 · 비용 제한">
          <div className="mcp-guardrail-list">
            <div className={`mcp-guardrail-row ${mcp.freeOnly ? '' : 'warn'}`}>
              <Toggle
                label="Opus 무료 범위만 허용"
                checked={mcp.freeOnly}
                onChange={(freeOnly) => patchMcp({ freeOnly })}
              />
              <span className={`pill ${mcp.freeOnly ? 'safe' : 'warn'}`}>
                {mcp.freeOnly ? '≤1024 · ≤28스텝' : '유료 허용'}
              </span>
            </div>

            <div className="mcp-guardrail-row">
              <Toggle
                label="큐 등록 시 일시 중지"
                checked={mcp.pauseOnEnqueue}
                onChange={(pauseOnEnqueue) => patchMcp({ pauseOnEnqueue })}
              />
              <span className="pill">{mcp.pauseOnEnqueue ? '승인 대기' : '즉시 생성'}</span>
            </div>

            <div className="mcp-guardrail-row">
              <Toggle
                label="라이브러리 쓰기 허용"
                checked={mcp.allowWrite}
                onChange={(allowWrite) => patchMcp({ allowWrite })}
              />
              <span className="pill">{mcp.allowWrite ? '허용' : '차단'}</span>
            </div>

            <div className="mcp-guardrail-row">
              <Toggle
                label="생성 큐 등록 허용"
                checked={mcp.allowGenerate}
                onChange={(allowGenerate) =>
                  patchMcp({
                    allowGenerate,
                    ...(allowGenerate
                      ? { disabledTools: mcp.disabledTools.filter((t) => t !== 'enqueue_scenes') }
                      : {}),
                  })
                }
              />
              <span className="pill">{mcp.allowGenerate ? '허용' : '차단'}</span>
            </div>

            <div className={`mcp-guardrail-row ${mcp.allowRisuCardRead ? 'warn' : ''}`}>
              <Toggle
                label="열린 Risu 카드 읽기 허용"
                checked={mcp.allowRisuCardRead}
                onChange={(allowRisuCardRead) => {
                  if (!allowRisuCardRead) {
                    patchMcp({ allowRisuCardRead: false });
                    return;
                  }
                  void confirmRisuCardAiWarning({ channel: 'mcp', force: true }).then((ok) => {
                    if (ok) {
                      patchMcp({
                        allowRisuCardRead: true,
                        disabledTools: mcp.disabledTools.filter((t) => !RISU_TOOLS.has(t)),
                      });
                    }
                  });
                }}
              />
              <span className={`pill ${mcp.allowRisuCardRead ? 'warn' : ''}`}>
                {mcp.allowRisuCardRead ? '허용 (주의)' : '차단'}
              </span>
            </div>

            {mcp.disabledTools.length > 0 && (
              <div className="mcp-guardrail-row">
                <span className="mcp-disabled-summary">
                  개별 차단된 도구 <b>{mcp.disabledTools.length}개</b>
                </span>
                <button type="button" className="link-button" onClick={() => setMcpTab('tools')}>
                  도구 테스트에서 관리
                </button>
              </div>
            )}

            <div className="mcp-batch-limit">
              <NumberField
                label="1회 최대 생성 수"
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

        <Card
          title="외부 AI 주의 사항"
          actions={
            <button
              type="button"
              className="link-button"
              onClick={() => void confirmMcpRiskWarning({ force: true })}
            >
              전문 보기
            </button>
          }
        >
          <div className="mcp-risk-banner">
            <p>
              <b>데이터 학습 위험:</b> 로컬 AI가 아닌 외부 AI에 연결하면 프롬프트·설정이 서비스
              정책에 따라 학습에 쓰일 수 있습니다.
            </p>
            <p>
              <b>계정 · API 제한 위험:</b> 연결한 외부 AI 서비스·API와 NovelAI 양쪽 모두 정책 위반
              시 계정 또는 API 이용이 제한될 수 있습니다.
            </p>
          </div>
        </Card>

        <Card title="수동 설정 복사">
          <div className="mcp-client-pills" role="tablist" aria-label="AI 클라이언트">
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
                  className="with-icon"
                  onClick={() => void copyMcpConfig(selectedClient)}
                >
                  <Icon name="copy" size={13} /> 설정 복사
                </button>
              </div>
              <pre className="mcp-snippet-box">{preview.content}</pre>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
