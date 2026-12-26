import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  DockerAuthMode,
  DockerNetworkMode,
  DockerStatus,
  DockerWorkspaceMode,
} from '../../../shared/docker';
import { Modal } from '../../components/Dialogs';
import { confirmDialog, openDialog } from '../../components/dialogStack';
import { Icon } from '../../components/Icon';
import { Card, NumberField } from '../../components/ui';
import { dockerApi } from '../../desktop';
import { run, toast } from '../../store';

type StartChoice = 'cancel' | 'keep' | 'quit';

function askSharedWorkspaceStart(actionLabel: string): Promise<StartChoice> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice: StartChoice, close: () => void) => {
      if (settled) return;
      settled = true;
      close();
      resolve(choice);
    };
    void openDialog((close) => (
      <Modal
        title="작업 폴더 공유 안내"
        onClose={() => finish('cancel', close)}
        footer={
          <>
            <button type="button" onClick={() => finish('cancel', close)}>
              취소
            </button>
            <button type="button" onClick={() => finish('keep', close)}>
              앱 유지하고 {actionLabel}
            </button>
            <button type="button" className="accent" onClick={() => finish('quit', close)}>
              {actionLabel} 후 앱 종료
            </button>
          </>
        }
      >
        <p className="docker-dialog-text">
          현재 데스크톱 앱과 Docker가 같은 작업 폴더를 공유하고 있습니다. 데이터 충돌을 막으려면
          Docker를 시작한 뒤 데스크톱 앱을 종료하십시오.
        </p>
      </Modal>
    )).then(() => {
      if (!settled) resolve('cancel');
    });
  });
}

function tailscaleBadge(status: DockerStatus): { label: string; tone: 'ok' | 'warn' | 'muted' } {
  if (!status.tailscaleRunning) return { label: '대기', tone: 'muted' };
  switch (status.tailscaleState) {
    case 'running':
      return { label: '연결됨', tone: 'ok' };
    case 'needs-approval':
      return { label: '기기 승인 대기', tone: 'warn' };
    case 'needs-login':
      return { label: '로그인 필요', tone: 'warn' };
    case 'starting':
      return { label: '연결 중', tone: 'muted' };
    default:
      return { label: '실행 중', tone: 'muted' };
  }
}

function statusSubtitle(status: DockerStatus | null): string {
  if (!status) return '상태를 확인하는 중…';
  if (status.busyOperation === 'rebuild') return '업데이트 빌드 중…';
  if (status.busyOperation === 'start') return '서버 시작 중…';
  if (status.busyOperation === 'stop') return '서버 중지 중…';
  if (status.busyOperation === 'sync') return '번들 동기화 중…';
  if (!status.dockerInstalled) return 'Docker Desktop 미설치';
  if (!status.daemonRunning) return 'Docker Desktop 미실행';
  if (!status.configured) return '설정 필요';
  if (status.running) {
    const version = status.builtVersion ? `v${status.builtVersion}` : `v${status.appVersion}`;
    return status.needsRebuild
      ? `실행 중 · ${version} (새 버전 v${status.appVersion} 반영 필요)`
      : `실행 중 · ${version}`;
  }
  if (!status.builtVersion) return '중지됨 · 초기 빌드 필요';
  return status.needsRebuild
    ? `중지됨 · 새 버전 v${status.appVersion} 반영 필요`
    : `중지됨 · v${status.builtVersion}`;
}

export function DockerTab() {
  const [status, setStatus] = useState<DockerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [networkMode, setNetworkMode] = useState<DockerNetworkMode>('tailscale');
  const [workspaceMode, setWorkspaceMode] = useState<DockerWorkspaceMode>('shared');
  const [customWorkspaceDir, setCustomWorkspaceDir] = useState('');
  const [hostname, setHostname] = useState('nai-rice');
  const [authKey, setAuthKey] = useState('');
  const [clearAuthKey, setClearAuthKey] = useState(false);
  const [authMode, setAuthMode] = useState<DockerAuthMode>('tailscale');
  const [allowedUser, setAllowedUser] = useState('');
  const [proxyPort, setProxyPort] = useState(38471);
  const [proxyUserHeader, setProxyUserHeader] = useState('');
  const [extraArgs, setExtraArgs] = useState('');
  const [dirty, setDirty] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  const hydrateForm = useCallback((next: DockerStatus) => {
    setNetworkMode(next.config.networkMode);
    setWorkspaceMode(next.config.workspaceMode);
    setCustomWorkspaceDir(next.config.customWorkspaceDir);
    setHostname(next.config.hostname);
    setAuthMode(next.config.authMode);
    setAllowedUser(next.config.allowedUser);
    setProxyPort(next.config.proxyPort);
    setProxyUserHeader(next.config.proxyUserHeader);
    setExtraArgs(next.config.extraArgs);
    setAuthKey('');
    setClearAuthKey(false);
    setDirty(false);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await dockerApi().dockerStatus();
      setStatus(next);
      if (!dirtyRef.current) hydrateForm(next);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setLoading(false);
    }
  }, [hydrateForm]);

  useEffect(() => {
    void refresh();
    return dockerApi().onDockerStatus((next) => {
      setStatus(next);
      if (next.busyOperation) setLogOpen(true);
      if (!dirtyRef.current) hydrateForm(next);
    });
  }, [refresh, hydrateForm]);

  useEffect(() => {
    if (logOpen && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [logOpen, status?.logs.length]);

  const busy = Boolean(status?.busyOperation);

  const selectNetworkMode = (nextMode: DockerNetworkMode) => {
    setNetworkMode(nextMode);
    if (nextMode === 'proxy' && authMode === 'tailscale') {
      setAuthMode('password');
    } else if (nextMode === 'tailscale' && authMode === 'proxy') {
      setAuthMode('tailscale');
    }
    setDirty(true);
  };

  const persistConfig = async (): Promise<DockerStatus> => {
    const next = await dockerApi().dockerSaveConfig({
      networkMode,
      workspaceMode,
      customWorkspaceDir: workspaceMode === 'custom' ? customWorkspaceDir : undefined,
      hostname,
      authKey: clearAuthKey ? '' : authKey.trim() ? authKey.trim() : undefined,
      authMode,
      allowedUser,
      proxyPort,
      proxyUserHeader,
      extraArgs,
    });
    setStatus(next);
    hydrateForm(next);
    return next;
  };

  const handleSave = () => {
    void run('Docker 설정을 저장하는 중', async () => {
      const next = await persistConfig();
      toast(
        next.running
          ? 'Docker 연결 설정을 저장했습니다. 실행 중인 서버에 반영하려면 중지 후 다시 시작하십시오.'
          : 'Docker 연결 설정을 저장했습니다.',
      );
    });
  };

  const handleResetWebPassword = () => {
    void confirmDialog({
      title: '웹 접속 비밀번호 초기화',
      message:
        '저장된 웹 접속 비밀번호와 로그인 세션을 초기화하시겠습니까? 다음 접속 시 새 비밀번호를 다시 설정할 수 있습니다.',
      confirmLabel: '초기화',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      void run('웹 접속 비밀번호를 초기화하는 중', async () => {
        const result = await dockerApi().dockerResetWebPassword();
        setStatus(result.status);
        toast(result.message);
      });
    });
  };

  const handleStartOrRebuild = (mode: 'start' | 'rebuild') => {
    void (async () => {
      let current = status;
      if (!current) return;
      if (dirty || !current.configured) {
        try {
          current = await persistConfig();
        } catch (error) {
          toast(error instanceof Error ? error.message : String(error), 'error');
          return;
        }
      }
      let quitAfterStart = false;
      if (current.sharesWorkspace) {
        const choice = await askSharedWorkspaceStart(mode === 'rebuild' ? '빌드 시작' : '시작');
        if (choice === 'cancel') return;
        quitAfterStart = choice === 'quit';
      }
      setLogOpen(true);
      await run(
        mode === 'rebuild' ? 'Docker 이미지를 업데이트 빌드하는 중' : 'Docker 서버를 시작하는 중',
        async () => {
          const result =
            mode === 'rebuild'
              ? await dockerApi().dockerRebuild({ quitAfterStart })
              : await dockerApi().dockerStart({ quitAfterStart });
          setStatus(result.status);
          toast(quitAfterStart ? `${result.message} 데스크톱 앱을 종료합니다.` : result.message);
        },
      );
    })();
  };

  const handleStop = () => {
    setLogOpen(true);
    void run('Docker 서버를 중지하는 중', async () => {
      const result = await dockerApi().dockerStop();
      setStatus(result.status);
      toast(result.message);
    });
  };

  const handleSync = () => {
    void run('서버 번들을 동기화하는 중', async () => {
      const result = await dockerApi().dockerSyncBundle();
      setStatus(result.status);
      toast(result.message);
    });
  };

  const handleExportShortcuts = (target: 'desktop' | 'pick') => {
    void run('Docker 바로가기(.bat)를 만드는 중', async () => {
      const result = await dockerApi().dockerExportShortcuts(target);
      if (!result) return;
      toast(
        target === 'desktop'
          ? '바탕화면에 Docker 실행 파일(.bat) 2개를 만들었습니다.'
          : `${result.directory}에 실행 파일(.bat) 2개를 저장했습니다.`,
      );
    });
  };

  const handlePickWorkspace = () => {
    void dockerApi()
      .dockerPickWorkspaceDir()
      .then((picked) => {
        if (!picked) return;
        setWorkspaceMode('custom');
        setCustomWorkspaceDir(picked);
        setDirty(true);
      });
  };

  const copyText = (value: string, successMessage: string) => {
    void navigator.clipboard.writeText(value).then(
      () => toast(successMessage),
      () => toast('클립보드에 복사하지 못했습니다.', 'error'),
    );
  };

  const canRunDocker = Boolean(status && status.dockerInstalled && status.daemonRunning && !busy);
  const canBuild = Boolean(canRunDocker && status?.bundleAvailable);
  const ts = status && status.config.networkMode === 'tailscale' ? tailscaleBadge(status) : null;
  const highlightRebuild = Boolean(
    status && (status.needsRebuild || (status.configured && !status.builtVersion)),
  );

  return (
    <>
      <Card
        title="Docker 웹 서버"
        subtitle={statusSubtitle(status)}
        actions={
          <div className="agent-card-actions">
            <button
              type="button"
              className="with-icon"
              disabled={loading || busy}
              onClick={() => void refresh()}
            >
              <Icon name="refresh" size={14} />
              <span>새로 고침</span>
            </button>
            <button
              type="button"
              className={highlightRebuild ? 'accent' : ''}
              disabled={!canBuild}
              onClick={() => handleStartOrRebuild('rebuild')}
            >
              업데이트 빌드
            </button>
            <button
              type="button"
              className={status?.running || highlightRebuild ? 'with-icon' : 'accent with-icon'}
              disabled={!canRunDocker || (!status?.running && !status?.bundleAvailable)}
              onClick={() => (status?.running ? handleStop() : handleStartOrRebuild('start'))}
            >
              <Icon name={status?.running ? 'pause' : 'play'} size={14} />
              <span>{status?.running ? '중지' : '시작'}</span>
            </button>
          </div>
        }
      >
        {status && (
          <div className="docker-status-strip">
            <span className={`docker-pill ${status.daemonRunning ? 'ok' : 'err'}`}>
              Docker Desktop ·{' '}
              {status.daemonRunning ? '실행 중' : status.dockerInstalled ? '미실행' : '미설치'}
            </span>
            <span className={`docker-pill ${status.running ? 'ok' : 'muted'}`}>
              웹 서버 · {status.running ? '실행 중' : '중지됨'}
            </span>
            {ts ? (
              <span className={`docker-pill ${ts.tone}`}>Tailscale · {ts.label}</span>
            ) : (
              <span className={`docker-pill ${status.running ? 'ok' : 'muted'}`}>
                리버스 프록시 · 127.0.0.1:{status.config.proxyPort}
              </span>
            )}
            <span className={`docker-pill ${status.needsRebuild ? 'warn' : 'muted'}`}>
              {status.builtVersion
                ? status.needsRebuild
                  ? `빌드 v${status.builtVersion} → 앱 v${status.appVersion}`
                  : `빌드 v${status.builtVersion}`
                : `앱 v${status.appVersion} (미빌드)`}
            </span>
          </div>
        )}

        {status?.config.networkMode === 'tailscale' && status.tailscaleUrl && (
          <div className="path-row">
            <code>{status.tailscaleUrl}</code>
            <button
              type="button"
              className="with-icon"
              onClick={() => copyText(status.tailscaleUrl!, 'Tailscale 주소를 복사했습니다.')}
            >
              <Icon name="copy" size={14} />
              <span>주소 복사</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void dockerApi()
                  .dockerOpenUrl(status.tailscaleUrl!)
                  .catch((error: unknown) =>
                    toast(error instanceof Error ? error.message : String(error), 'error'),
                  )
              }
            >
              브라우저에서 열기
            </button>
          </div>
        )}

        {status?.config.networkMode === 'proxy' && status.proxyUrl && (
          <div className="path-row">
            <code>{status.proxyUrl}</code>
            <button
              type="button"
              className="with-icon"
              onClick={() => copyText(status.proxyUrl!, '프록시 전달 주소를 복사했습니다.')}
            >
              <Icon name="copy" size={14} />
              <span>전달 주소 복사</span>
            </button>
          </div>
        )}

        {status?.dockerError && <p className="field-error">{status.dockerError}</p>}
        {status?.bundleMissingReason && <p className="field-error">{status.bundleMissingReason}</p>}
        {status?.config.networkMode === 'tailscale' &&
          status.tailscaleState === 'needs-approval' && (
            <p className="docker-notice">
              Tailscale 관리자 콘솔(Machines)에서 기기를 승인하십시오.
            </p>
          )}
        {status?.config.networkMode === 'tailscale' && status.tailscaleState === 'needs-login' && (
          <p className="docker-notice">
            Tailscale 로그인 키가 만료되었거나 유효하지 않습니다. 새 Auth Key를 저장한 뒤 다시
            시작하십시오.
          </p>
        )}
        {status?.sharesWorkspace && status.running && (
          <p className="docker-notice">
            현재 작업 폴더를 공유 중입니다. 데이터 충돌을 막으려면 데스크톱 앱을 종료하십시오.
          </p>
        )}

        <details
          className="docker-log-details"
          open={logOpen}
          onToggle={(event) => setLogOpen((event.target as HTMLDetailsElement).open)}
        >
          <summary>실행 로그 {status?.logs.length ? `(${status.logs.length}줄)` : ''}</summary>
          <pre ref={logRef} className="docker-log-box">
            {status?.logs.length ? status.logs.join('\n') : '아직 실행 로그가 없습니다.'}
          </pre>
        </details>
      </Card>

      <Card
        title="연결 설정"
        actions={
          <button
            type="button"
            className={dirty || !status?.configured ? 'accent' : ''}
            disabled={busy || (!dirty && Boolean(status?.configured))}
            onClick={handleSave}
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
              onChange={() => selectNetworkMode('tailscale')}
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
              onChange={() => selectNetworkMode('proxy')}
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
              onChange={() => {
                setWorkspaceMode('shared');
                setDirty(true);
              }}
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
              onChange={() => {
                setWorkspaceMode('isolated');
                setDirty(true);
              }}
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
              onChange={() => {
                setWorkspaceMode('custom');
                setDirty(true);
              }}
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
            <button type="button" onClick={handlePickWorkspace}>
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
                  onChange={(event) => {
                    setHostname(event.target.value);
                    setDirty(true);
                  }}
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
                    onChange={(event) => {
                      setAuthKey(event.target.value);
                      setClearAuthKey(false);
                      setDirty(true);
                    }}
                  />
                  {status?.config.hasAuthKey && !clearAuthKey && (
                    <button
                      type="button"
                      onClick={() => {
                        setAuthKey('');
                        setClearAuthKey(true);
                        setDirty(true);
                      }}
                    >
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
                  onChange={() => {
                    setAuthMode('tailscale');
                    setDirty(true);
                  }}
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
                  onChange={() => {
                    setAuthMode('password');
                    setDirty(true);
                  }}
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
                  onChange={(event) => {
                    setAllowedUser(event.target.value);
                    setDirty(true);
                  }}
                />
              </label>
            )}

            <label className="stack-field">
              <span>추가 Tailscale 옵션 (선택)</span>
              <input
                value={extraArgs}
                placeholder="예: --advertise-tags=tag:nai-rice"
                onChange={(event) => {
                  setExtraArgs(event.target.value);
                  setDirty(true);
                }}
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
                onChange={(port) => {
                  setProxyPort(port);
                  setDirty(true);
                }}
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
                  onChange={() => {
                    setAuthMode('password');
                    setDirty(true);
                  }}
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
                  onChange={() => {
                    setAuthMode('proxy');
                    setDirty(true);
                  }}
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
                    onChange={(event) => {
                      setProxyUserHeader(event.target.value);
                      setDirty(true);
                    }}
                  />
                </label>
                <label className="stack-field">
                  <span>허용 사용자 (선택)</span>
                  <input
                    value={allowedUser}
                    placeholder="비워 두면 프록시 인증 통과 사용자 모두 허용"
                    onChange={(event) => {
                      setAllowedUser(event.target.value);
                      setDirty(true);
                    }}
                  />
                </label>
              </div>
            )}
          </>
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
              onClick={handleResetWebPassword}
            >
              비밀번호 초기화
            </button>
          </div>
        )}
      </Card>

      <Card title="바로가기 · 번들 파일">
        <div className="path-row">
          <code>{status?.dockerDir ?? '…'}</code>
          <button
            type="button"
            className="with-icon"
            onClick={() =>
              void dockerApi()
                .dockerOpenFolder()
                .catch((error: unknown) =>
                  toast(error instanceof Error ? error.message : String(error), 'error'),
                )
            }
          >
            <Icon name="folder" size={14} />
            <span>폴더에서 보기</span>
          </button>
        </div>
        <div className="button-row">
          <button type="button" disabled={busy} onClick={() => handleExportShortcuts('desktop')}>
            바탕화면에 .bat 만들기
          </button>
          <button type="button" disabled={busy} onClick={() => handleExportShortcuts('pick')}>
            다른 폴더에 .bat 저장…
          </button>
          <button type="button" disabled={busy || !status?.bundleAvailable} onClick={handleSync}>
            번들 동기화
          </button>
        </div>
        <p className="hint">
          저장 파일: <code>NAI-RICE-도커-켜기-끄기.bat</code>,{' '}
          <code>NAI-RICE-도커-업데이트-빌드.bat</code> (위 영구 폴더 기준).
        </p>
      </Card>
    </>
  );
}
