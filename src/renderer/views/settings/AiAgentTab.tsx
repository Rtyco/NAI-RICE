import { AgentResponseCard } from './agent/AgentResponseCard';
import { useEffect } from 'react';
import { refreshAgentKeyStatus } from '../../agentStore';
import { useLibrary } from '../../store';
import { patchSettings } from './patchSettings';
import { AgentConnectionCard } from './agent/AgentConnectionCard';
import { AgentContextCostCard } from './agent/AgentContextCostCard';
import { AgentGuardrailsCard, AgentPermissionsCard } from './agent/AgentPermissionsCard';
import { AgentPromptCard } from './agent/AgentPromptCard';
import { AgentRisuGuideCard } from './agent/AgentRisuGuideCard';

export function AiAgentSettingsPanel({ layout = 'compact' }: { layout?: 'compact' | 'wide' }) {
  const settings = useLibrary().settings;
  const agent = settings.agent;
  const mcp = settings.mcp;

  useEffect(() => {
    void refreshAgentKeyStatus();
  }, []);

  const patchAgent = (patch: Partial<typeof agent>) =>
    patchSettings((current) => ({ ...current, agent: { ...current.agent, ...patch } }));

  const patchMcp = (patch: Partial<typeof mcp>) =>
    patchSettings((current) => ({ ...current, mcp: { ...current.mcp, ...patch } }));

  if (layout === 'wide') {
    return (
      <div className="mcp-connect-grid">
        <div className="mcp-connect-col">
          <AgentConnectionCard agent={agent} layout={layout} onPatch={patchAgent} />
          <AgentResponseCard agent={agent} onPatch={patchAgent} />
          <AgentPromptCard
            agent={agent}
            tagValidation={mcp.tagValidation}
            layout={layout}
            onPatch={patchAgent}
            onChangeTagValidation={(tagValidation) => patchMcp({ tagValidation })}
          />
        </div>
        <div className="mcp-connect-col">
          <AgentContextCostCard agent={agent} onPatch={patchAgent} />
          <AgentRisuGuideCard agent={agent} layout={layout} onPatch={patchAgent} />
          <AgentPermissionsCard agent={agent} onPatch={patchAgent} />
          <AgentGuardrailsCard mcp={mcp} onPatch={patchMcp} />
        </div>
      </div>
    );
  }

  return (
    <>
      <AgentConnectionCard agent={agent} layout={layout} onPatch={patchAgent} />
      <AgentResponseCard agent={agent} onPatch={patchAgent} />
      <AgentContextCostCard agent={agent} onPatch={patchAgent} />
      <AgentPromptCard
        agent={agent}
        tagValidation={mcp.tagValidation}
        layout={layout}
        onPatch={patchAgent}
        onChangeTagValidation={(tagValidation) => patchMcp({ tagValidation })}
      />
      <AgentRisuGuideCard agent={agent} layout={layout} onPatch={patchAgent} />
      <AgentPermissionsCard agent={agent} onPatch={patchAgent} />
      <AgentGuardrailsCard mcp={mcp} onPatch={patchMcp} />
    </>
  );
}

export function AiAgentTab() {
  return <AiAgentSettingsPanel layout="compact" />;
}
