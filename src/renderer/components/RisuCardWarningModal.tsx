import { useState } from 'react';
import { Modal } from './Dialogs';

export type RisuAiWarningChannel = 'agent' | 'mcp';

export function RisuAiWarningModal({
  channel,
  cardName,
  sourceName,
  isLocalAgent,
  onDecision,
}: {
  channel: RisuAiWarningChannel;
  cardName?: string;
  sourceName?: string;
  isLocalAgent: boolean;
  onDecision: (confirmed: boolean) => void;
}) {
  const [checked, setChecked] = useState(false);

  return (
    <Modal
      title="Risu 카드 외부 AI 분석 주의"
      onClose={() => onDecision(false)}
      footer={
        <>
          <button type="button" onClick={() => onDecision(false)}>
            취소
          </button>
          <button
            type="button"
            className="accent"
            disabled={!checked}
            onClick={() => onDecision(true)}
          >
            확인하고 계속
          </button>
        </>
      }
    >
      <div className="mcp-risk-warning">
        <div className="risu-warn-meta">
          {(cardName || sourceName) && (
            <span className="risu-warn-target">
              <b>{cardName || sourceName}</b>
              {cardName && sourceName && cardName !== sourceName && <code>{sourceName}</code>}
            </span>
          )}
          <span className={`pill ${channel === 'agent' && isLocalAgent ? 'safe' : 'warn'}`}>
            {channel === 'mcp'
              ? 'MCP 외부 연결'
              : isLocalAgent
                ? '현재 로컬 AI 연결'
                : '외부 AI API 연결'}
          </span>
        </div>

        <div className="mcp-risk-box">
          <b>외부 AI 전송 · 학습 위험</b>
          <p>
            {channel === 'agent' && isLocalAgent
              ? '현재는 로컬 AI에 연결되어 있으나, 외부 API나 MCP로 전환하면 카드의 프롬프트·로어북·설정이 외부 서버로 전송되어 서비스 정책에 따라 저장·학습에 쓰일 수 있습니다.'
              : 'MCP 또는 외부 AI API로 카드를 분석하면 카드의 프롬프트·로어북·설정이 외부 서버로 전송되며, 서비스 정책에 따라 저장·학습에 사용될 수 있습니다.'}
          </p>
        </div>

        <div className="mcp-risk-box danger">
          <b>타인 제작 카드 무단 분석 자제</b>
          <p>
            본인이 직접 제작했거나 제작자의 허락을 받은 카드에만 사용하십시오. 타인이 제작한
            봇·카드를 허락 없이 외부 AI에 넘겨 분석·추출하거나 재가공하는 행위는 제작자의 배포
            의사와 창작물 존중 원칙에 어긋납니다.
          </p>
        </div>

        <label className="risu-warn-check">
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => setChecked(event.target.checked)}
          />
          <span>
            본인 제작 카드이거나 제작자 허락을 확인했으며, 외부 전송·학습 위험을 이해했습니다.
          </span>
        </label>
      </div>
    </Modal>
  );
}

export function RisuLocalOpenNoticeModal({
  sourceName,
  onDecision,
}: {
  sourceName?: string;
  onDecision: (confirmed: boolean) => void;
}) {
  return (
    <Modal
      title="Risu 카드 열기"
      onClose={() => onDecision(false)}
      footer={
        <>
          <button type="button" onClick={() => onDecision(false)}>
            취소
          </button>
          <button type="button" className="accent" autoFocus onClick={() => onDecision(true)}>
            열기
          </button>
        </>
      }
    >
      <div className="mcp-risk-warning">
        {sourceName && (
          <div className="risu-warn-meta">
            <code>{sourceName}</code>
            <span className="pill safe">로컬 편집</span>
          </div>
        )}
        <div className="mcp-risk-box">
          <b>외부 전송 없음 · 창작물 존중 안내</b>
          <p>
            Risu 카드 탭에서 편집할 때는 파일이 외부로 전송되지 않습니다. 다만 타인이 제작한 카드를
            허락 없이 외부 AI(MCP · API)로 분석·추출하는 것은 자제해 주십시오.
          </p>
        </div>
      </div>
    </Modal>
  );
}
