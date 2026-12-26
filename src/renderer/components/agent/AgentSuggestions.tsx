import type { AgentSlashCommandDef } from '../../../core/ai/agentCommands';
import type { AgentMentionCandidate } from '../../../core/ai/agentMentions';

export function AgentSuggestions<T extends AgentSlashCommandDef | AgentMentionCandidate>({
  label,
  items,
  active,
  onHighlight,
  onChoose,
}: {
  label: string;
  items: readonly T[];
  active: number;
  onHighlight: (index: number) => void;
  onChoose: (item: T) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="ai-slash-menu" role="listbox" aria-label={label}>
      {items.map((item, index) => (
        <button
          key={'kind' in item ? `${item.kind}-${item.id}` : item.id}
          type="button"
          role="option"
          aria-selected={index === active}
          className={`ai-slash-item ${index === active ? 'active' : ''}`}
          onMouseMove={() => index !== active && onHighlight(index)}
          onMouseDown={(event) => {
            event.preventDefault();
            onChoose(item);
          }}
        >
          {'kind' in item ? (
            <>
              <span className="ai-mention-row">
                <span className="pill">{item.badge}</span>
                <b>{item.label}</b>
              </span>
              {item.sublabel && <span className="ai-mention-sub">{item.sublabel}</span>}
            </>
          ) : (
            <>
              <code>
                {item.name}
                {item.args ? ` ${item.args}` : ''}
              </code>
              <span>{item.label}</span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}
