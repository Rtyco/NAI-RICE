import type {
  DockerAuthMode,
  DockerNetworkMode,
  DockerStatus,
  DockerWorkspaceMode,
} from '../../../../shared/docker';
import { Card, NumberField } from '../../../components/ui';

export function DockerConnectionCard({
  status,
  busy,
  dirty,
  networkMode,
  workspaceMode,
  customWorkspaceDir,
  hostname,
  authKey,
  clearAuthKey,
  authMode,
  webAgent,
  onWebAgentChange,
  allowedUser,
  proxyPort,
  proxyUserHeader,
  extraArgs,
  onSelectNetworkMode,
  onWorkspaceModeChange,
  onPickWorkspace,
  onHostnameChange,
  onAuthKeyChange,
  onClearAuthKey,
  onAuthModeChange,
  onAllowedUserChange,
  onProxyPortChange,
  onProxyUserHeaderChange,
  onExtraArgsChange,
  onSave,
  onResetWebPassword,
}: {
  status: DockerStatus | null;
  busy: boolean;
  dirty: boolean;
  networkMode: DockerNetworkMode;
  workspaceMode: DockerWorkspaceMode;
  customWorkspaceDir: string;
  hostname: string;
  authKey: string;
  clearAuthKey: boolean;
  authMode: DockerAuthMode;
  webAgent: boolean;
  onWebAgentChange: (enabled: boolean) => void;
  allowedUser: string;
  proxyPort: number;
  proxyUserHeader: string;
  extraArgs: string;
  onSelectNetworkMode: (mode: DockerNetworkMode) => void;
  onWorkspaceModeChange: (mode: DockerWorkspaceMode) => void;
  onPickWorkspace: () => void;
  onHostnameChange: (value: string) => void;
  onAuthKeyChange: (value: string) => void;
  onClearAuthKey: () => void;
  onAuthModeChange: (mode: DockerAuthMode) => void;
  onAllowedUserChange: (value: string) => void;
  onProxyPortChange: (port: number) => void;
  onProxyUserHeaderChange: (value: string) => void;
  onExtraArgsChange: (value: string) => void;
  onSave: () => void;
  onResetWebPassword: () => void;
}) {
  return (
    <Card
      title="연결 설정"
      actions={
        <button
          type="button"
          className={dirty || !status?.configured ? 'accent' : ''}
          disabled={busy || (!dirty && Boolean(status?.configured))}
          onClick={onSave}
        >
          설정 저장
        </button>
      }
    >
      <div className="docker-section-label">접속 방식</div>
      <div className="docker-mode-group two" role="radiogroup" aria-label="접속 방식">
        <label className={`docker-mode-option ${networkMode === 'tailscale' ? 'active' : ''}`}>
          <input
            type="radio"
            name="docker-network-mode"
            checked={networkMode === 'tailscale'}
            onChange={() => onSelectNetworkMode('tailscale')}
          />
          <span>
            <b>Tailscale 전용 HTTPS</b>
            <small>열린 포트 0개 · 외부(5G/LTE) 자동 HTTPS</small>
          </span>
        </label>
        <label className={`docker-mode-option ${networkMode === 'proxy' ? 'active' : ''}`}>
          <input
            type="radio"
            name="docker-network-mode"
            checked={networkMode === 'proxy'}
            onChange={() => onSelectNetworkMode('proxy')}
          />
          <span>
            <b>자체 HTTPS 리버스 프록시</b>
            <small>Caddy · Nginx · Authelia · Cloudflare Access</small>
          </span>
        </label>
      </div>

      <div className="docker-section-label">작업 폴더</div>
      <div className="docker-mode-group" role="radiogroup" aria-label="작업 폴더 방식">
        <label className={`docker-mode-option ${workspaceMode === 'shared' ? 'active' : ''}`}>
          <input
            type="radio"
            name="docker-workspace-mode"
            checked={workspaceMode === 'shared'}
            onChange={() => onWorkspaceModeChange('shared')}
          />
          <span>
            <b>현재 앱 작업 폴더 연동</b>
            <small>{status?.appWorkspaceDir ?? '…'}</small>
          </span>
        </label>
        <label className={`docker-mode-option ${workspaceMode === 'isolated' ? 'active' : ''}`}>
          <input
            type="radio"
            name="docker-workspace-mode"
            checked={workspaceMode === 'isolated'}
            onChange={() => onWorkspaceModeChange('isolated')}
          />
          <span>
            <b>Docker 전용 별도 폴더</b>
            <small>{status ? `${status.dockerDir}\\workspace` : '…'}</small>
          </span>
        </label>
        <label className={`docker-mode-option ${workspaceMode === 'custom' ? 'active' : ''}`}>
          <input
            type="radio"
            name="docker-workspace-mode"
            checked={workspaceMode === 'custom'}
            onChange={() => onWorkspaceModeChange('custom')}
          />
          <span>
            <b>폴더 직접 지정</b>
            <small>{customWorkspaceDir || '선택 안 함'}</small>
          </span>
        </label>
      </div>

      {workspaceMode === 'custom' && (
        <div className="path-row">
          <code>{customWorkspaceDir || '폴더를 선택하십시오.'}</code>
          <button type="button" onClick={onPickWorkspace}>
            폴더 찾기…
          </button>
        </div>
      )}

      {workspaceMode === 'shared' && (
        <p className="hint">
          평소 작업 폴더를 공유할 때는 Windows 데스크톱 앱과 Docker를 동시에 실행하지 마십시오.
        </p>
      )}

      {networkMode === 'tailscale' ? (
        <>
          <div className="two-column-fields">
            <label className="stack-field">
              <span>Tailscale 기기 이름</span>
              <input
                value={hostname}
                placeholder="nai-rice"
                onChange={(event) => onHostnameChange(event.target.value)}
              />
            </label>
            <label className="stack-field">
              <span>
                Tailscale Auth Key
                {status?.config.hasAuthKey && !clearAuthKey && (
                  <em className="docker-key-tag"> ({status.config.authKeyPreview})</em>
                )}
              </span>
              <div className="docker-key-row">
                <input
                  type="password"
                  autoComplete="off"
                  value={authKey}
                  placeholder={
                    status?.config.hasAuthKey && !clearAuthKey
                      ? '저장됨 (인증 완료 시 자동 삭제)'
                      : status?.tailscaleState === 'running'
                        ? '인증 완료 (키 자동 삭제됨)'
                        : '1회용 키 권장 (tskey-auth-...)'
                  }
                  onChange={(event) => onAuthKeyChange(event.target.value)}
                />
                {status?.config.hasAuthKey && !clearAuthKey && (
                  <button type="button" onClick={onClearAuthKey}>
                    지우기
                  </button>
                )}
              </div>
            </label>
          </div>

          <div className="docker-section-label">웹 접속 인증</div>
          <div className="docker-mode-group two" role="radiogroup" aria-label="웹 접속 인증 방식">
            <label className={`docker-mode-option ${authMode === 'tailscale' ? 'active' : ''}`}>
              <input
                type="radio"
                name="docker-auth-mode"
                checked={authMode === 'tailscale'}
                onChange={() => onAuthModeChange('tailscale')}
              />
              <span>
                <b>Tailscale 인증만 사용</b>
                <small>승인된 기기에서 비밀번호 없이 바로 접속</small>
              </span>
            </label>
            <label className={`docker-mode-option ${authMode === 'password' ? 'active' : ''}`}>
              <input
                type="radio"
                name="docker-auth-mode"
                checked={authMode === 'password'}
                onChange={() => onAuthModeChange('password')}
              />
              <span>
                <b>Tailscale + 앱 비밀번호</b>
                <small>4자 이상 비밀번호 추가 입력 (재시작 시 유지)</small>
              </span>
            </label>
          </div>

          {authMode === 'tailscale' && (
            <label className="stack-field">
              <span>허용 Tailscale 계정 이메일 (선택)</span>
              <input
                value={allowedUser}
                placeholder="비워 두면 내 Tailnet의 승인된 기기 모두 허용"
                onChange={(event) => onAllowedUserChange(event.target.value)}
              />
            </label>
          )}

          <label className="stack-field">
            <span>추가 Tailscale 옵션 (선택)</span>
            <input
              value={extraArgs}
              placeholder="예: --advertise-tags=tag:nai-rice"
              onChange={(event) => onExtraArgsChange(event.target.value)}
            />
          </label>
        </>
      ) : (
        <>
          <p className="docker-notice">
            반드시 인증을 거는 HTTPS 리버스 프록시 뒤에 두고, 로컬 포트(127.0.0.1:{proxyPort})를
            인터넷에 직접 공개하지 마십시오.
          </p>
          <div className="two-column-fields">
            <NumberField
              label="로컬 전달 포트 (127.0.0.1)"
              value={proxyPort}
              min={1024}
              max={65535}
              integer
              onChange={onProxyPortChange}
            />
            <label className="stack-field">
              <span>프록시 전달 주소</span>
              <input readOnly value={`http://127.0.0.1:${proxyPort}`} />
            </label>
          </div>

          <div className="docker-section-label">웹 접속 인증</div>
          <div className="docker-mode-group two" role="radiogroup" aria-label="웹 접속 인증 방식">
            <label className={`docker-mode-option ${authMode === 'password' ? 'active' : ''}`}>
              <input
                type="radio"
                name="docker-auth-mode"
                checked={authMode === 'password'}
                onChange={() => onAuthModeChange('password')}
              />
              <span>
                <b>앱 비밀번호 사용 (권장)</b>
                <small>프록시 뒤에서도 4자 이상 비밀번호로 한 번 더 보호</small>
              </span>
            </label>
            <label className={`docker-mode-option ${authMode === 'proxy' ? 'active' : ''}`}>
              <input
                type="radio"
                name="docker-auth-mode"
                checked={authMode === 'proxy'}
                onChange={() => onAuthModeChange('proxy')}
              />
              <span>
                <b>프록시 인증 헤더 사용</b>
                <small>Authelia · Cloudflare Access 등이 주입한 헤더로 통과</small>
              </span>
            </label>
          </div>

          {authMode === 'proxy' && (
            <div className="two-column-fields">
              <label className="stack-field">
                <span>프록시 인증 사용자 헤더</span>
                <input
                  value={proxyUserHeader}
                  placeholder="Remote-User 또는 Cf-Access-Authenticated-User-Email"
                  onChange={(event) => onProxyUserHeaderChange(event.target.value)}
                />
              </label>
              <label className="stack-field">
                <span>허용 사용자 (선택)</span>
                <input
                  value={allowedUser}
                  placeholder="비워 두면 프록시 인증 통과 사용자 모두 허용"
                  onChange={(event) => onAllowedUserChange(event.target.value)}
                />
              </label>
            </div>
          )}
        </>
      )}

      <label className="check">
        <input
          type="checkbox"
          checked={webAgent}
          onChange={(e) => onWebAgentChange(e.target.checked)}
        />
        웹에서 AI 에이전트 사용
      </label>
      {webAgent && (
        <p className="hint">
          접속한 기기에서 대화 기록과 등록된 AI 계정을 공유합니다. API 사용료가 발생할 수 있습니다.
        </p>
      )}
      {(authMode === 'password' || status?.hasWebPassword) && (
        <div className="storage-line docker-auth-row">
          <span>
            웹 접속 비밀번호 <b>{status?.hasWebPassword ? '설정됨' : '미설정'}</b>
          </span>
          <button
            type="button"
            className="danger"
            disabled={busy || !status?.hasWebPassword}
            onClick={onResetWebPassword}
          >
            비밀번호 초기화
          </button>
        </div>
      )}
    </Card>
  );
}
