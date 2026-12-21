// What a message's timeline shows. Steps come from the turn (saved on the message); reasoning and tool
// calls still sitting in the text are added here, which covers a reply that is streaming right now and
// ones saved before turns had steps.

import type { TurnStep } from './agentTurn';
import { replyReasoning, splitReply, toolCallsIn } from './replyParts';

export function timelineSteps(msg: { content?: unknown; steps?: TurnStep[]; isStreaming?: boolean }): TurnStep[] {
  const live = !!msg.isStreaming;
  // A turn that ended part-way (Stop, a crash, a quit) can leave a step marked as running.
  const steps: TurnStep[] = (msg.steps ?? []).map(s => (s.status === 'running' && !live ? { ...s, status: 'failed', result: 'stopped' } : s));

  const reasoning = replyReasoning(msg.content);
  if (reasoning) {
    const thinking = live && reasoning.open;
    steps.push({ id: 'reasoning', kind: 'reasoning', label: thinking ? 'Thinking' : 'Reasoning', text: reasoning.text, status: thinking ? 'running' : 'done' });
  }
  const calls = splitReply(msg.content).filter(p => p.kind === 'action');
  if (calls.length && live) {
    steps.push({ id: 'preparing', kind: 'action', label: 'Working out what to do', status: 'running' });
  } else {
    // Still in the text of a finished reply, so the app never ran it. Say so, rather than leave the
    // model's "I've added it" standing on its own.
    calls.forEach((p, i) => {
      const call = p.kind === 'action' ? toolCallsIn(p.body)[0] : undefined;
      const what = call?.title ?? call?.query ?? [call?.op, call?.tool].filter(Boolean).join(' ');
      steps.push({ id: `unrun-${i}`, kind: 'action', label: 'Not run', detail: String(what || 'an unreadable action'), status: 'failed' });
    });
  }
  return steps;
}

/** The folded line: "3 steps · 54 games found". */
export function timelineSummary(steps: TurnStep[]): string {
  const did = steps.filter(s => s.kind === 'lookup' || s.kind === 'action');
  if (!did.length) return 'Reasoning';
  const last = [...did].reverse().find(s => s.result)?.result;
  if (did.length === 1) return [did[0].label, did[0].kind === 'action' ? did[0].detail : undefined, last].filter(Boolean).join(' · ');
  const failed = did.filter(s => s.status === 'failed').length;
  return [`${did.length} steps`, failed && failed < did.length ? `${failed} didn't work` : undefined, last].filter(Boolean).join(' · ');
}
