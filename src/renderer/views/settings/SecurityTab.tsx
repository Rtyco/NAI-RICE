import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Card } from '../../components/ui';
import { appApi } from '../../desktop';
import { run, toast } from '../../store';

export function SecurityTab() {
  const [mode, setMode] = useState<'tailscale' | 'password'>('password');
  const [tailscaleUser, setTailscaleUser] = useState<string>();
  const [sessions, setSessions] = useState<number>();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const loadSessions = useCallback(() => {
    void appApi()
      .authSessionInfo?.()
      .then((info) => {
        setMode(info.mode === 'tailscale' ? 'tailscale' : 'password');
        setTailscaleUser(info.tailscaleUser);
        setSessions(info.sessions);
      })
      .catch(() => undefined);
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

  if (mode === 'tailscale') {
    return (
      <Card title="Tailscale 인증">
        <div className="storage-line">
          <span>
            인증 계정 <b>{tailscaleUser ?? 'Tailscale 기기'}</b>
          </span>
        </div>
        <p className="hint">
          Tailscale 계정 인증으로 접속 중입니다. 추가 앱 비밀번호를 켜려면 PC 앱의 프로그램 설정 ›
          모바일 · Docker에서 인증 방식을 변경하십시오.
        </p>
      </Card>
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
            <button type="submit" className="accent">
              비밀번호 변경
            </button>
          </div>
        </form>
      </Card>
    </>
  );
}
