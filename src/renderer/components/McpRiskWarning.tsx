import { useState } from 'react';
import { Toggle } from './ui';

export function McpRiskWarningMessage({
  allowSkip,
  onSkipChange,
}: {
  allowSkip: boolean;
  onSkipChange: (skip: boolean) => void;
}) {
  const [skip, setSkip] = useState(false);
  return (
    <div className="mcp-risk-warning">
      <div className="mcp-risk-box">
        <b>외부 AI 모델 학습 위험</b>
        <p>
          Ollama 등 로컬 AI가 아닌 외부 AI 서비스(클라우드 모델·소비자 요금제 등)에 MCP를 연결하면,
          전달되는 프롬프트·캐릭터 설정·생성 이미지 썸네일이 해당 서비스 정책에 따라 모델 학습에
          사용될 수 있습니다.
        </p>
      </div>
      <div className="mcp-risk-box danger">
        <b>계정 이용 제한(밴) 위험</b>
        <p>
          MCP에 연결해 사용하는 외부 AI 서비스·API(구독 계정·API 키)와 NovelAI 양쪽 모두, 약관에
          어긋나는 연동·콘텐츠 정책 위반·자동·반복 요청 시 각 서비스 정책에 따라 계정 또는 API 이용
          제한(정지·밴) 사유가 될 수 있습니다.
        </p>
      </div>
      <p className="hint">
        안전 설정(Opus 무료 범위만 허용 · 큐 일시 중지 대기)을 확인한 뒤 본인 책임하에 사용하십시오.
      </p>
      {allowSkip && (
        <>
          <Toggle
            label="다시 표시 안 함"
            checked={skip}
            onChange={(value) => {
              setSkip(value);
              onSkipChange(value);
            }}
          />
          <p className="hint">프로그램 설정 › MCP 서버에서 다시 켤 수 있습니다.</p>
        </>
      )}
    </div>
  );
}
