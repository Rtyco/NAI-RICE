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
import { Card } from '../../components/ui';
import { dockerApi } from '../../desktop';
import { run, toast } from '../../store';
import { DockerConnectionCard } from './docker/DockerConnectionCard';
import { DockerStatusCard } from './docker/DockerStatusCard';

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

export function DockerTab() {
  const [status, setStatus] = useState<DockerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [networkMode, setNetworkMode] = useState<DockerNetworkMode>('tailscale');
  const [workspaceMode, setWorkspaceMode] = useState<DockerWorkspaceMode>('shared');
  const [customWorkspaceDir, setCustomWorkspaceDir] = useState('');
  const [hostname, setHostname] = useState('nai-rice');
  const [authKey, setAuthKey] = useState('');
  const [clearAuthKey, setClearAuthKey] = useState(false);
  const [webAgent, setWebAgent] = useState(false);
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
    setWebAgent(next.config.webAgent === true);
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
      webAgent,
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

  const openUrl = (url: string) => {
    void dockerApi()
      .dockerOpenUrl(url)
      .catch((error: unknown) =>
        toast(error instanceof Error ? error.message : String(error), 'error'),
      );
  };

  const canRunDocker = Boolean(status && status.dockerInstalled && status.daemonRunning && !busy);
  const canBuild = Boolean(canRunDocker && status?.bundleAvailable);
  const highlightRebuild = Boolean(
    status && (status.needsRebuild || (status.configured && !status.builtVersion)),
  );

  return (
    <>
      <DockerStatusCard
        status={status}
        loading={loading}
        busy={busy}
        canRunDocker={canRunDocker}
        canBuild={canBuild}
        highlightRebuild={highlightRebuild}
        logOpen={logOpen}
        logRef={logRef}
        onLogToggle={setLogOpen}
        onRefresh={() => void refresh()}
        onStartOrRebuild={handleStartOrRebuild}
        onStop={handleStop}
        onCopyText={copyText}
        onOpenUrl={openUrl}
      />

      <DockerConnectionCard
        status={status}
        busy={busy}
        dirty={dirty}
        networkMode={networkMode}
        workspaceMode={workspaceMode}
        customWorkspaceDir={customWorkspaceDir}
        hostname={hostname}
        authKey={authKey}
        clearAuthKey={clearAuthKey}
        authMode={authMode}
        webAgent={webAgent}
        onWebAgentChange={(enabled) => {
          setWebAgent(enabled);
          setDirty(true);
        }}
        allowedUser={allowedUser}
        proxyPort={proxyPort}
        proxyUserHeader={proxyUserHeader}
        extraArgs={extraArgs}
        onSelectNetworkMode={selectNetworkMode}
        onWorkspaceModeChange={(mode) => {
          setWorkspaceMode(mode);
          setDirty(true);
        }}
        onPickWorkspace={handlePickWorkspace}
        onHostnameChange={(value) => {
          setHostname(value);
          setDirty(true);
        }}
        onAuthKeyChange={(value) => {
          setAuthKey(value);
          setClearAuthKey(false);
          setDirty(true);
        }}
        onClearAuthKey={() => {
          setAuthKey('');
          setClearAuthKey(true);
          setDirty(true);
        }}
        onAuthModeChange={(mode) => {
          setAuthMode(mode);
          setDirty(true);
        }}
        onAllowedUserChange={(value) => {
          setAllowedUser(value);
          setDirty(true);
        }}
        onProxyPortChange={(port) => {
          setProxyPort(port);
          setDirty(true);
        }}
        onProxyUserHeaderChange={(value) => {
          setProxyUserHeader(value);
          setDirty(true);
        }}
        onExtraArgsChange={(value) => {
          setExtraArgs(value);
          setDirty(true);
        }}
        onSave={handleSave}
        onResetWebPassword={handleResetWebPassword}
      />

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
