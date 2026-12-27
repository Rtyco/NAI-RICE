import { capabilities, effectiveOptions } from '../../../src/core/ai/responseSettings';
import type { AgentSettings } from '../../../src/core/ai/types';
export function responseParameters(
  agent: AgentSettings,
  supported?: readonly string[],
): Record<string, unknown> {
  const o = effectiveOptions(agent, supported);
  const { route } = capabilities(agent);
  const { temperature, topP, topK, maxOutput, budget, effort, presencePenalty, frequencyPenalty } =
    o;
  if (route === 'gemini' || route === 'vertex') {
    const generationConfig = {
      temperature,
      topP,
      topK,
      maxOutputTokens: maxOutput,
      presencePenalty,
      frequencyPenalty,
      thinkingConfig: effort
        ? { thinkingLevel: effort.toUpperCase() }
        : budget !== undefined
          ? { thinkingBudget: budget }
          : undefined,
    };
    return Object.values(generationConfig).some((v) => v !== undefined) ? { generationConfig } : {};
  }
  const body: Record<string, unknown> = {
    temperature,
    top_p: topP,
    top_k: topK,
    frequency_penalty: frequencyPenalty,
    presence_penalty: presencePenalty,
    repeat_penalty: o.repeatPenalty,
    seed: o.seed,
  };
  if (maxOutput !== undefined)
    body[o.limitKey ?? (route === 'openai' ? 'max_completion_tokens' : 'max_tokens')] = maxOutput;
  if (route === 'anthropic') {
    if (budget) body.thinking = { type: 'enabled', budget_tokens: budget };
    if (effort) {
      body.output_config = { effort };
      if (agent.model.includes('-4-')) body.thinking = { type: 'adaptive' };
    }
  } else if (route === 'openrouter') {
    if (effort || budget) body.reasoning = effort ? { effort } : { max_tokens: budget };
  } else if (route === 'deepseek' && effort) {
    body.thinking = { type: effort === 'none' ? 'disabled' : 'enabled' };
    if (effort !== 'none') body.reasoning_effort = effort;
  } else if (effort) body.reasoning_effort = effort;
  return body;
}
