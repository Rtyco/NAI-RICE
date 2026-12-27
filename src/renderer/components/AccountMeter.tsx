import { useEffect, useRef, useState } from 'react';
import { shownV5Boost, shownV5Quota, totalV5Quota } from '../../core/providers/NaiCost';
import { refreshAccount, run, useStore } from '../store';
import { Icon } from './Icon';

function elapsed(iso: string | undefined, now: number): string {
  if (!iso) return '조회 전';
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 10) return '방금';
  if (seconds < 60) return `${seconds}초 전`;
  return `${Math.floor(seconds / 60)}분 전`;
}

/** 메인 프로세스가 생성할 때마다, 그리고 1분마다 다시 조회해 알린다. */
export function AccountMeter() {
  const token = useStore((state) => state.token);
  const [now, setNow] = useState(() => Date.now());
  const [change, setChange] = useState<{ anlas?: number; quota?: number; key: number }>();
  const previous = useRef<{ anlas?: number; quota?: number }>({});
  const quota = shownV5Quota(token);
  const boost = shownV5Boost(token);
  const total = totalV5Quota(token);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const before = previous.current;
    previous.current = { anlas: token.anlas, quota: total };
    const anlasDelta =
      before.anlas !== undefined && token.anlas !== undefined ? token.anlas - before.anlas : 0;
    const quotaDelta = before.quota !== undefined && total !== undefined ? total - before.quota : 0;
    setNow(Date.now());
    if (!anlasDelta && !quotaDelta) return;
    setChange({ anlas: anlasDelta || undefined, quota: quotaDelta || undefined, key: Date.now() });
    const timer = setTimeout(() => setChange(undefined), 8_000);
    return () => clearTimeout(timer);
  }, [token.anlas, total, token.checkedAt]);

  if (token.unreadable) return <span className="pill token-missing">NovelAI 토큰 읽기 실패</span>;
  if (!token.stored) return <span className="pill token-missing">NovelAI 토큰 미설정</span>;
  const signed = (value: number) =>
    value > 0 ? `+${value.toLocaleString()}` : value.toLocaleString();
  return (
    <button
      className={`account-meter ${change ? 'changed' : ''}`}
      key={change?.key}
      title={[
        (token.accounts?.length ?? 0) > 1 &&
          token.accounts?.find((account) => account.active)?.name,
        quota !== undefined &&
          boost > 0 &&
          `V5 기본 ${quota}% · Usage Boost +${boost}% (합계 ${total}%)`,
        '계정 상태 다시 조회',
        token.checkedAt && `마지막 조회 ${new Date(token.checkedAt).toLocaleTimeString()}`,
      ]
        .filter(Boolean)
        .join(' · ')}
      onClick={() => void run('계정 상태를 확인하는 중', refreshAccount)}
    >
      {quota !== undefined && (
        <span className="meter">
          <small>V5 무료</small>
          <b>
            {quota}%{boost > 0 && <span className="quota-boost">+{boost}%</span>}
          </b>
          <span className="quota-track mini">
            <span style={{ width: `${Math.min(100, quota)}%` }} />
          </span>
          {change?.quota && (
            <em className={change.quota > 0 ? 'up' : 'down'}>{signed(change.quota)}%</em>
          )}
        </span>
      )}
      <span className="meter">
        <small>Anlas</small>
        <b>{token.anlas?.toLocaleString() ?? '—'}</b>
        {change?.anlas && (
          <em className={change.anlas > 0 ? 'up' : 'down'}>{signed(change.anlas)}</em>
        )}
      </span>
      <small className="checked">
        <Icon name="refresh" size={12} /> {elapsed(token.checkedAt, now)}
      </small>
    </button>
  );
}
