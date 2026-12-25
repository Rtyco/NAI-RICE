import { useCallback, useEffect, useState, type FormEvent } from 'react';
import App from '../App';
import { resetWorkspaceSession } from '../store';
import { createWebApi } from '../webApi';

type AuthMode = 'tailscale' | 'password' | 'proxy';

type AuthState = {
  loading: boolean;
  mode: AuthMode;
  initialized: boolean;
  authenticated: boolean;
  error?: string;
};

export function WebBootstrap() {
  const [state, setState] = useState<AuthState>({
    loading: true,
    mode: 'password',
    initialized: true,
    authenticated: false,
  });
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleUnauthorized = useCallback(() => {
    resetWorkspaceSession();
    setPassword('');
    setConfirm('');
    setState((current) => ({
      loading: false,
      mode: current.mode,
      initialized: true,
      authenticated: false,
    }));
  }, []);

  const attachApi = useCallback(
    (authMode: AuthMode) => {
      window.referenceDesk = createWebApi({ onUnauthorized: handleUnauthorized, authMode });
    },
    [handleUnauthorized],
  );

  const checkStatus = useCallback(async () => {
    try {
      const response = await fetch('/api/auth/status', { credentials: 'same-origin' });
      const data = (await response.json()) as {
        mode?: AuthMode;
        initialized?: boolean;
        authenticated?: boolean;
      };
      const mode: AuthMode =
        data.mode === 'tailscale' ? 'tailscale' : data.mode === 'proxy' ? 'proxy' : 'password';
      if (data.authenticated) attachApi(mode);
      setState({
        loading: false,
        mode,
        initialized: data.initialized === true,
        authenticated: data.authenticated === true,
      });
    } catch {
      setState({
        loading: false,
        mode: 'password',
        initialized: true,
        authenticated: false,
        error: '서버에 연결할 수 없습니다. 잠시 후 다시 시도하십시오.',
      });
    }
  }, [attachApi]);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || state.mode !== 'password') return;
    if (!state.initialized && password !== confirm) {
      setState((current) => ({ ...current, error: '비밀번호 확인이 일치하지 않습니다.' }));
      return;
    }
    setSubmitting(true);
    setState((current) => ({ ...current, error: undefined }));
    try {
      const endpoint = state.initialized ? '/api/auth/login' : '/api/auth/setup';
      const response = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-NAI-RICE-Client': '1',
        },
        body: JSON.stringify({ password }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setState((current) => ({
          ...current,
          error: data.error ?? `인증에 실패했습니다 (${response.status}).`,
        }));
        return;
      }
      setPassword('');
      setConfirm('');
      attachApi('password');
      setState({ loading: false, mode: 'password', initialized: true, authenticated: true });
    } catch {
      setState((current) => ({
        ...current,
        error: '서버와 통신하지 못했습니다.',
      }));
    } finally {
      setSubmitting(false);
    }
  };

  if (state.authenticated) return <App />;

  return (
    <div className="auth-gate">
      <form className="auth-card" onSubmit={(event) => void submit(event)}>
        <h1>NAI RICE</h1>
        {state.loading ? (
          <p className="hint">접속 상태를 확인하는 중…</p>
        ) : state.mode !== 'password' ? (
          <>
            <p className="field-error">
              {state.mode === 'proxy'
                ? '리버스 프록시 인증 헤더를 확인할 수 없습니다. 인증이 설정된 HTTPS 리버스 프록시를 통해 접속하고 NAI_RICE_PROXY_USER_HEADER 설정을 확인하십시오.'
                : 'Tailscale 인증 정보를 확인할 수 없습니다. 승인된 기기에서 Tailscale HTTPS 주소로 접속하거나 PC 앱의 프로그램 설정 › 모바일 · Docker에서 인증 방식을 변경하십시오.'}
            </p>
            <button type="button" className="accent auth-submit" onClick={() => void checkStatus()}>
              다시 확인
            </button>
          </>
        ) : (
          <>
            <p className="hint">
              {state.initialized
                ? '계속하려면 접속 비밀번호를 입력하십시오.'
                : '처음 실행입니다. 웹 접속에 사용할 비밀번호(4자 이상)를 설정하십시오.'}
            </p>
            <label className="stack-field">
              <span>비밀번호</span>
              <input
                type="password"
                autoComplete={state.initialized ? 'current-password' : 'new-password'}
                value={password}
                minLength={4}
                required
                autoFocus
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {!state.initialized && (
              <label className="stack-field">
                <span>비밀번호 확인</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  minLength={4}
                  required
                  onChange={(event) => setConfirm(event.target.value)}
                />
              </label>
            )}
            {state.error && <p className="field-error">{state.error}</p>}
            <button type="submit" className="accent auth-submit" disabled={submitting}>
              {submitting ? '확인 중…' : state.initialized ? '로그인' : '비밀번호 설정 후 시작'}
            </button>
            {state.initialized && (
              <p className="hint">
                비밀번호를 잊으셨다면 PC의 NAI RICE 프로그램 설정 › 모바일 · Docker에서 초기화할 수
                있습니다.
              </p>
            )}
          </>
        )}
      </form>
    </div>
  );
}
