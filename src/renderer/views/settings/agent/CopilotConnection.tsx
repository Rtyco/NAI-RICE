import { useState, useRef, useEffect } from 'react';
import type { CopilotLoginAction, CopilotLoginState } from '../../../../core/ai/types';
import {
  clearAgentKey,
  fetchAgentModels,
  refreshAgentKeyStatus,
  saveAgentKey,
  useAgentStore,
} from '../../../agentStore';
import { agentApi, appApi } from '../../../desktop';
import { Toggle } from '../../../components/ui';
import { errorMessage, toast, flushSaves } from '../../../store';

type Login = { id: string; timer?: ReturnType<typeof setTimeout> };
function cancel(login: Login) {
  clearTimeout(login.timer);
  void agentApi()
    .agentCopilotLogin('cancel', login.id)
    .catch(() => undefined);
}

export function CopilotConnection({ modelCacheKey }: { modelCacheKey: string }) {
  const keyStatus = useAgentStore((s) => s.keyStatus);
  const account = keyStatus.copilotAccount;
  const stored = keyStatus.stored.copilot;
  const [input, setInput] = useState('');
  const [state, setState] = useState<CopilotLoginState | 'starting'>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [remember, setRemember] = useState(false);
  const current = useRef<Login | undefined>(undefined);
  useEffect(
    () => () => {
      if (current.current) {
        cancel(current.current);
        current.current = undefined;
      }
    },
    [],
  );

  async function advance(login: Login, action: CopilotLoginAction) {
    try {
      if ((action === 'start' || action === 'start-persistent') && !(await flushSaves()))
        throw new Error('설정을 저장한 뒤 다시 시도하십시오.');
      if (current.current !== login) return;
      const result = await agentApi().agentCopilotLogin(action, login.id);
      if (current.current !== login) {
        if (result.kind === 'complete') await refreshAgentKeyStatus();
        else cancel(login);
        return;
      }
      if (result.kind === 'complete') {
        current.current = undefined;
        setState(undefined);
        useAgentStore.setState({ testResult: undefined, fetchedModels: [], fetchedModelsKey: '' });
        await refreshAgentKeyStatus();
        toast('GitHub에 로그인했습니다.');
        await fetchAgentModels(modelCacheKey);
        return;
      }
      setState(result);
      if (result.kind === 'waiting')
        login.timer = setTimeout(() => void advance(login, 'poll'), 1600);
    } catch (e) {
      if (current.current !== login) return;
      current.current = undefined;
      cancel(login);
      setState(undefined);
      setError(errorMessage(e));
    }
  }

  async function saveToken() {
    setSaving(true);
    setError('');
    try {
      if (await saveAgentKey('copilot', input)) {
        setInput('');
        await fetchAgentModels(modelCacheKey);
      }
    } finally {
      setSaving(false);
    }
  }

  function start() {
    if (current.current) return;
    const login = { id: crypto.randomUUID() };
    current.current = login;
    setError('');
    setState('starting');
    setInput('');
    void advance(
      login,
      remember && keyStatus.copilotLoginPersistence ? 'start-persistent' : 'start',
    );
  }

  function openGitHub(code: string) {
    void navigator.clipboard?.writeText(code).then(
      () => toast('인증 코드를 복사했습니다.'),
      () => toast('인증 코드를 직접 복사하십시오.', 'error'),
    );
    void appApi()
      .openReleasePage('https://github.com/login/device')
      .catch(() => setError('github.com/login/device를 열 수 없습니다.'));
  }

  if (stored)
    return (
      <div className="agent-key-box">
        <div className="agent-key-head">
          <span>{account ? 'GitHub 계정' : 'GitHub 개인 토큰'}</span>
          <code>{keyStatus.previews.copilot}</code>
        </div>
        {account?.temporary && <p className="hint">서버를 다시 시작하면 로그인이 해제됩니다.</p>}
        {account && !account.temporary && keyStatus.copilotLoginPersistence !== undefined && (
          <p className="hint">서버에 로그인 정보를 암호화하여 저장했습니다.</p>
        )}
        <button
          type="button"
          className="danger-quiet"
          onClick={() => void clearAgentKey('copilot')}
        >
          {account ? 'GitHub 연결 해제' : '개인 토큰 삭제'}
        </button>
      </div>
    );

  return (
    <div className="agent-key-box">
      {!state ? (
        <>
          {keyStatus.copilotLoginPersistence ? (
            <>
              <Toggle label="서버에 로그인 정보 저장" checked={remember} onChange={setRemember} />
              {remember && (
                <p className="hint">
                  서버에 암호화하여 저장합니다. 이 서버에 접속한 모든 기기에서 같은 계정을
                  사용합니다.
                </p>
              )}
            </>
          ) : keyStatus.copilotLoginPersistence === false ? (
            <p className="hint">
              서버에 GitHub OAuth App의 Client ID가 설정되지 않아 임시 로그인만 가능합니다.
            </p>
          ) : null}
          <button
            type="button"
            className="accent"
            disabled={saving || !keyStatus.secureStorageAvailable}
            onClick={start}
          >
            GitHub 계정으로 로그인
          </button>
          <details>
            <summary>개인 토큰으로 연결</summary>
            <div className="agent-key-box">
              <span className="hint">GitHub 개인용 세분화 토큰 (Copilot Requests)</span>
              <div className="agent-key-row">
                <input
                  type="password"
                  autoComplete="off"
                  aria-label="GitHub 개인 토큰"
                  placeholder="github_pat_…"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                />
                <button
                  type="button"
                  disabled={saving || !input.trim() || !keyStatus.secureStorageAvailable}
                  onClick={() => void saveToken()}
                >
                  저장
                </button>
              </div>
            </div>
          </details>
        </>
      ) : (
        <>
          {state === 'starting' ? (
            <p role="status">인증 코드 요청 중…</p>
          ) : state.kind === 'waiting' && state.code ? (
            <>
              <div className="agent-key-head">
                <span>GitHub 인증 코드</span>
                <code className="copilot-code">{state.code}</code>
              </div>
              <button type="button" className="accent" onClick={() => openGitHub(state.code)}>
                코드 복사 후 GitHub 열기
              </button>
              <p role="status" className="hint">
                github.com/login/device · 승인 대기 중
              </p>
            </>
          ) : state.kind === 'consent' ? (
            <>
              <p className="field-error">
                서버에 보안 저장소가 없어 인증 정보가 임시 메모리 파일에 암호화되지 않은 상태로
                저장됩니다. 서버를 다시 시작하면 로그인이 해제됩니다.
              </p>
              <button
                type="button"
                onClick={() => {
                  const login = current.current;
                  if (login) {
                    setState('starting');
                    void advance(login, 'allow-temporary');
                  }
                }}
              >
                임시 저장에 동의하고 로그인
              </button>
            </>
          ) : (
            <p role="status">로그인 확인 중…</p>
          )}
          <button
            type="button"
            onClick={() => {
              const login = current.current;
              current.current = undefined;
              if (login) cancel(login);
              setState(undefined);
              setError('');
            }}
          >
            취소
          </button>
        </>
      )}
      {!keyStatus.secureStorageAvailable && (
        <p className="field-error">보안 저장소를 사용할 수 없습니다.</p>
      )}
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}
