import type { AgentMessage } from '../../../core/ai/types';

export function countUndoableSteps(messages: AgentMessage[]): number {
  let count = 0;
  for (const msg of messages) {
    for (const step of msg.steps ?? []) {
      if (step.undoable && !step.undone && step.activityId) count += 1;
    }
  }
  return count;
}
