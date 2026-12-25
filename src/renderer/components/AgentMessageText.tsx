import { Fragment, useMemo } from 'react';
import { parseAgentInlineSegments, TARGET_KIND_LABEL } from '../../core/ai/agentLinks';
import { agentTargetIcon, navigateToAgentTarget } from '../agentNavigation';
import { Icon } from './Icon';

export function AgentMessageText({ text }: { text: string }) {
  const segments = useMemo(() => parseAgentInlineSegments(text), [text]);
  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.type === 'text') return <Fragment key={idx}>{seg.value}</Fragment>;
        if (seg.type === 'code') {
          return (
            <code key={idx} className="agent-inline-code">
              {seg.value}
            </code>
          );
        }
        if (seg.type === 'bold') return <strong key={idx}>{seg.value}</strong>;
        return (
          <button
            key={idx}
            type="button"
            className="agent-inline-link"
            title={`${TARGET_KIND_LABEL[seg.kind]} 열기`}
            onClick={() => navigateToAgentTarget({ kind: seg.kind, id: seg.id })}
          >
            <Icon name={agentTargetIcon(seg.kind)} size={12} />
            <span>{seg.label}</span>
          </button>
        );
      })}
    </>
  );
}
