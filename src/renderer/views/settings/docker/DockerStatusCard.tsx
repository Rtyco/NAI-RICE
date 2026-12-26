import type { RefObject } from 'react';
import type { DockerStatus } from '../../../../shared/docker';
import { Icon } from '../../../components/Icon';
import { Card } from '../../../components/ui';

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

export function DockerStatusCard({
  status,
  loading,
  busy,
  canRunDocker,
  canBuild,
  highlightRebuild,
  logOpen,
  logRef,
  onLogToggle,
  onRefresh,
  onStartOrRebuild,
  onStop,
  onCopyText,
  onOpenUrl,
}: {
  status: DockerStatus | null;
  loading: boolean;
  busy: boolean;
  canRunDocker: boolean;
  canBuild: boolean;
  highlightRebuild: boolean;
  logOpen: boolean;
  logRef: RefObject<HTMLPreElement | null>;
  onLogToggle: (open: boolean) => void;
  onRefresh: () => void;
  onStartOrRebuild: (mode: 'start' | 'rebuild') => void;
  onStop: () => void;
  onCopyText: (value: string, message: string) => void;
  onOpenUrl: (url: string) => void;
}) {
  const ts = status && status.config.networkMode === 'tailscale' ? tailscaleBadge(status) : null;

  return (
    <Card
      title="Docker 웹 서버"
      subtitle={statusSubtitle(status)}
      actions={
        <div className="agent-card-actions">
          <button
            type="button"
            className="with-icon"
            disabled={loading || busy}
            onClick={onRefresh}
          >
            <Icon name="refresh" size={14} />
            <span>새로 고침</span>
          </button>
          <button
            type="button"
            className={highlightRebuild ? 'accent' : ''}
            disabled={!canBuild}
            onClick={() => onStartOrRebuild('rebuild')}
          >
            업데이트 빌드
          </button>
          <button
            type="button"
            className={status?.running || highlightRebuild ? 'with-icon' : 'accent with-icon'}
            disabled={!canRunDocker || (!status?.running && !status?.bundleAvailable)}
            onClick={() => (status?.running ? onStop() : onStartOrRebuild('start'))}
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
            onClick={() => onCopyText(status.tailscaleUrl!, 'Tailscale 주소를 복사했습니다.')}
          >
            <Icon name="copy" size={14} />
            <span>주소 복사</span>
          </button>
          <button type="button" onClick={() => onOpenUrl(status.tailscaleUrl!)}>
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
            onClick={() => onCopyText(status.proxyUrl!, '프록시 전달 주소를 복사했습니다.')}
          >
            <Icon name="copy" size={14} />
            <span>전달 주소 복사</span>
          </button>
        </div>
      )}

      {status?.dockerError && <p className="field-error">{status.dockerError}</p>}
      {status?.bundleMissingReason && <p className="field-error">{status.bundleMissingReason}</p>}
      {status?.config.networkMode === 'tailscale' && status.tailscaleState === 'needs-approval' && (
        <p className="docker-notice">Tailscale 관리자 콘솔(Machines)에서 기기를 승인하십시오.</p>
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
        onToggle={(event) => onLogToggle((event.target as HTMLDetailsElement).open)}
      >
        <summary>실행 로그 {status?.logs.length ? `(${status.logs.length}줄)` : ''}</summary>
        <pre ref={logRef} className="docker-log-box">
          {status?.logs.length ? status.logs.join('\n') : '아직 실행 로그가 없습니다.'}
        </pre>
      </details>
    </Card>
  );
}
