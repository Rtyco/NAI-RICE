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
import { useStore } from '../../store';
import { patchSettings } from '../settings/patchSettings';

const STATE_LABEL: Record<McpClientLinkState, string> = {
  connected: '연결됨',
  outdated: '갱신 필요',
  'not-connected': '미연결',
  'invalid-file': '파일 오류',
};

/**
 * LM Studio / Cherry Studio 스타일의 연결 설정 · 권한 안전장치 제어판.
 * 생성 칩(ChainChip)과 혼동되지 않도록 명확한 스위치와 위험 배지로 분리한다.
 */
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
            <small className="mcp-detected-tag">설치 감지됨</small>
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
                {item.state === 'outdated' ? '설정 갱신' : '자동 연결'}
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
          title="1클릭 자동 연결"
          subtitle="다른 MCP 설정은 그대로 두고 nai-rice 항목만 안전하게 추가·해제합니다."
          actions={
            <button type="button" className="link-button" onClick={() => void refreshMcpClients()}>
              상태 새로 고침
            </button>
          }
        >
          <div className="mcp-client-list">{clientStatuses.map(renderClientRow)}</div>

          <div className="mcp-connect-caveats">
            <b>자동 연결 주의 사항</b>
            <ul>
              <li>
                연결·갱신·해제 후 해당 AI 프로그램에서 <b>MCP 새로고침 또는 재시작</b>이 필요합니다
                (Claude Desktop은 트레이 아이콘까지 완전 종료 후 재실행).
              </li>
              <li>
                수정 전 원본 파일은 같은 폴더에 <code>.nai-rice.bak</code>으로 자동 백업됩니다. 기존
                파일에 주석이나 JSON 문법 오류가 있으면 덮어쓰지 않고 보호합니다.
              </li>
              <li>
                포트를 바꾸거나 인증 토큰을 재발급하면 <b>갱신 필요</b>가 표시되므로{' '}
                <b>설정 갱신</b>을 한 번 더 눌러 주십시오.
              </li>
              <li>
                Claude Desktop은 <code>npx mcp-remote</code> 브리지를 쓰므로 PC에 Node.js가 설치되어
                있어야 합니다.
              </li>
            </ul>
          </div>
        </Card>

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
      </div>

      <div className="mcp-connect-col">
        <Card
          title="권한 · 비용 안전장치"
          subtitle="외부 AI 에이전트가 실행할 수 있는 범위와 Anlas 보호 정책을 제어합니다."
          actions={
            <button type="button" className="link-button" onClick={() => setMcpTab('agent')}>
              내장 AI 에이전트 설정 →
            </button>
          }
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
              <b>계정 이용 제한(밴) 위험:</b> MCP에 연결한 외부 AI 서비스·API(구독 계정·API 키)와
              NovelAI 양쪽 모두, 약관·콘텐츠 정책 위반이나 자동·반복 요청에 따라 계정 또는 API
              이용이 제한될 수 있습니다. Opus 무료 범위·승인 대기·요청 간격 설정을 유지하십시오.
            </p>
            <div>
              <button
                type="button"
                className="link-button"
                onClick={() => void confirmMcpRiskWarning({ force: true })}
              >
                주의 사항 전문 보기
              </button>
            </div>
          </div>
        </Card>

        <Card
          title="수동 설정 복사"
          subtitle="직접 편집하거나 다른 MCP 클라이언트에 붙여 넣을 때 사용합니다."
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
                  className="with-icon"
                  onClick={() => void copyMcpConfig(selectedClient)}
                >
                  <Icon name="copy" size={13} /> 설정 복사 (실제 토큰 포함)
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
