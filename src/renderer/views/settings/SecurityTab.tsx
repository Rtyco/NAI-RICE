import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Card } from '../../components/ui';
import { appApi, appCapabilities } from '../../desktop';
import {
  canToggleWebFullscreen,
  promptPwaInstall,
  toggleWebFullscreen,
  usePwaState,
} from '../../pwaInstall';
import { run, toast } from '../../store';

function WebDisplayCard() {
  const standalone = usePwaState((state) => state.standalone);
  const fullscreen = usePwaState((state) => state.fullscreen);
  const canInstall = usePwaState((state) => Boolean(state.installPrompt));
  const canFullscreen = !standalone && canToggleWebFullscreen();

  return (
    <Card title="모바일 전체 화면 · 앱 설치">
      <div className="storage-line">
        <span>
          실행 형태 <b>{standalone ? '독립 앱 (주소창 없음)' : '브라우저 탭'}</b>
        </span>
        <div className="button-row">
          {canFullscreen && (
            <button type="button" onClick={() => void toggleWebFullscreen()}>
              {fullscreen ? '전체 화면 끝내기' : '전체 화면'}
            </button>
          )}
          {canInstall && (
            <button
              type="button"
              className="accent"
              onClick={() =>
                void promptPwaInstall().then((ok) => ok && toast('홈 화면에 앱으로 설치했습니다.'))
              }
            >
              홈 화면에 앱 설치
            </button>
          )}
        </div>
      </div>
      {!standalone && (
        <p className="hint">
          브라우저 메뉴의 「홈 화면에 추가」 또는 「앱 설치」로 열면 상·하단 브라우저 바 없이 전체
          화면으로 사용할 수 있습니다.
        </p>
      )}
    </Card>
  );
}

export function SecurityTab() {
  const [mode, setMode] = useState<'tailscale' | 'password' | 'proxy' | undefined>(
    () => appCapabilities().authMode,
  );
  const [externalUser, setExternalUser] = useState<string>();
  const [sessions, setSessions] = useState<number>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const loadSessions = useCallback(() => {
    setLoadFailed(false);
    void appApi()
      .authSessionInfo?.()
      .then((info) => {
        setMode(
          info.mode === 'tailscale' ? 'tailscale' : info.mode === 'proxy' ? 'proxy' : 'password',
        );
        setExternalUser(info.tailscaleUser ?? info.proxyUser);
        setSessions(info.sessions);
      })
      .catch(() => setLoadFailed(true));
  }, []);

  useEffect(loadSessions, [loadSessions]);

  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    if (newPassword !== confirmPassword) {
      toast('새 비밀번호 확인이 일치하지 않습니다.', 'error');
      return;
    }
    void run('비밀번호를 변경하는 중', async () => {
      await appApi().changePassword?.(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast('비밀번호를 변경했습니다. 다른 기기의 세션은 로그아웃되었습니다.');
      loadSessions();
    });
  };

  if (!mode) {
    return (
      <Card title="접속 · 보안">
        <p className="hint">
          {loadFailed ? '접속 인증 정보를 불러오지 못했습니다.' : '접속 인증 정보를 확인하는 중…'}
        </p>
      </Card>
    );
  }

  if (mode === 'tailscale' || mode === 'proxy') {
    return (
      <>
        <Card title={mode === 'proxy' ? '리버스 프록시 인증' : 'Tailscale 인증'}>
          <div className="storage-line">
            <span>
              인증 계정{' '}
              <b>{externalUser ?? (mode === 'proxy' ? '프록시 사용자' : 'Tailscale 기기')}</b>
            </span>
          </div>
          <p className="hint">
            {mode === 'proxy'
              ? '앞단 HTTPS 리버스 프록시의 인증 헤더로 접속 중입니다.'
              : 'Tailscale 계정 인증으로 접속 중입니다. 추가 앱 비밀번호를 켜려면 PC 앱의 프로그램 설정 › 모바일 · Docker에서 인증 방식을 변경하십시오.'}
          </p>
        </Card>
        <WebDisplayCard />
      </>
    );
  }

  return (
    <>
      <Card title="접속 세션">
        <div className="storage-line">
          <span>
            현재 로그인된 기기(세션) <b>{sessions ?? '…'}개</b>
          </span>
          <div className="button-row">
            <button
              onClick={() => void run('로그아웃하는 중', async () => appApi().logout?.(false))}
            >
              이 기기 로그아웃
            </button>
            <button
              className="danger"
              onClick={() =>
                void run('모든 기기에서 로그아웃하는 중', async () => appApi().logout?.(true))
              }
            >
              모든 기기 로그아웃
            </button>
          </div>
        </div>
      </Card>
      <Card title="접속 비밀번호 변경">
        <form onSubmit={submitPassword}>
          <label className="stack-field">
            <span>현재 비밀번호</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          </label>
          <label className="stack-field">
            <span>새 비밀번호 (4자 이상)</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={4}
              required
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </label>
          <label className="stack-field">
            <span>새 비밀번호 확인</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={4}
              required
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
          </label>
          <div className="button-row">
            <button type="submit" className="accent security-submit-btn">
              비밀번호 변경
            </button>
          </div>
        </form>
      </Card>
      <WebDisplayCard />
    </>
  );
}
