import { appCapabilities } from '../../desktop';
import { useState } from 'react';
import type { AgentAutoScope, AgentPendingPlan } from '../../../core/ai/types';
import { resolveAgentPlan } from '../../agentStore';
import { Icon } from '../Icon';

const SCOPE_LABEL: Record<AgentAutoScope, string> = {
  read: '읽기',
  write: '쓰기',
  generate: '생성 큐',
  export: '내보내기',
};

export function AgentPlanCard({ plan }: { plan: AgentPendingPlan }) {
  const defaultStage = plan.stages.find((item) => item.recommended)?.id ?? plan.stages[0]?.id ?? '';
  const [stageId, setStageId] = useState(defaultStage);
  const [answers, setAnswers] = useState<Record<string, string[]>>(() => {
    const init: Record<string, string[]> = {};
    for (const q of plan.questions) {
      if (q.defaultOption && q.options.includes(q.defaultOption)) {
        init[q.id] = [q.defaultOption];
      } else if (!q.multi && q.options[0]) {
        init[q.id] = [q.options[0]];
      }
    }
    return init;
  });
  const [note, setNote] = useState('');

  const toggleOption = (qId: string, option: string, multi?: boolean) => {
    setAnswers((prev) => {
      const current = prev[qId] ?? [];
      if (!multi) return { ...prev, [qId]: [option] };
      const exists = current.includes(option);
      const next = exists ? current.filter((item) => item !== option) : [...current, option];
      return { ...prev, [qId]: next };
    });
  };

  const web = appCapabilities().runtime === 'web';
  const submitPlan = (autoRun: boolean) => {
    void resolveAgentPlan({
      planId: plan.planId,
      stageId,
      autoRun,
      answers,
      ...(note.trim() ? { note: note.trim() } : {}),
    });
  };

  return (
    <section className="ai-plan-card" role="region" aria-label="단계 선택 계획">
      <div className="ai-plan-head">
        <span className="pill safe">계획 확인</span>
        <b>{plan.title}</b>
      </div>

      <div className="ai-plan-stages" role="radiogroup" aria-label="목표 단계">
        {plan.stages.map((stage) => {
          const picked = stageId === stage.id;
          const visibleScopes = stage.scopes.filter((sc) => sc !== 'read');
          return (
            <label key={stage.id} className={`ai-plan-stage ${picked ? 'active' : ''}`}>
              <input
                type="radio"
                name={`plan-stage-${plan.planId}`}
                checked={picked}
                onChange={() => setStageId(stage.id)}
              />
              <div className="ai-plan-stage-body">
                <div className="ai-plan-stage-title">
                  <span>{stage.label}</span>
                  {stage.recommended && <span className="pill safe">권장</span>}
                  {visibleScopes.map((sc) => (
                    <span key={sc} className={`pill kind-${sc}`}>
                      {SCOPE_LABEL[sc]}
                    </span>
                  ))}
                </div>
                {stage.summary && <small>{stage.summary}</small>}
              </div>
            </label>
          );
        })}
      </div>

      {plan.questions.length > 0 && (
        <div className="ai-plan-questions">
          {plan.questions.map((q) => {
            const selected = answers[q.id] ?? [];
            return (
              <div key={q.id} className="ai-plan-q">
                <span className="ai-plan-q-label">{q.label}</span>
                <div className="ai-plan-opts">
                  {q.options.map((opt) => {
                    const active = selected.includes(opt);
                    return (
                      <button
                        key={opt}
                        type="button"
                        className={`ai-plan-opt ${active ? 'active' : ''}`}
                        aria-pressed={active}
                        onClick={() => toggleOption(q.id, opt, q.multi)}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <input
        type="text"
        className="ai-plan-note"
        value={note}
        placeholder="추가 조건 (선택)…"
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submitPlan(!web);
          }
        }}
      />

      <div className="agent-step-actions">
        {!web && (
          <button type="button" className="accent with-icon" onClick={() => submitPlan(true)}>
            <Icon name="check-square" size={13} /> 이 단계까지 자동 실행
          </button>
        )}
        <button
          type="button"
          className={web ? 'accent' : undefined}
          onClick={() => submitPlan(false)}
        >
          단계마다 확인
        </button>
        <button
          type="button"
          className="danger-quiet"
          onClick={() => void resolveAgentPlan({ planId: plan.planId, cancelled: true })}
        >
          취소
        </button>
      </div>
    </section>
  );
}
