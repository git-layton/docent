import { describe, it, expect } from 'vitest';
import {
  buildConversationDigest,
  MIN_MESSAGES_TO_DIGEST,
} from '../../services/conversationDigest';

const at = new Date('2026-12-06T18:00:00Z');
const run = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 === 0 ? 'user' : 'bot',
    content: i === 0 ? 'How does the indexer handle short notes?' : `message body number ${i}`,
  }));

describe('buildConversationDigest', () => {
  it('declines to write anything for a short conversation', () => {
    expect(buildConversationDigest({ messages: run(5), agentId: 'a', now: at })).toBeNull();
  });

  it('writes under a path the semantic index can actually see', () => {
    // search_knowledge_semantic scopes by PATH PREFIX. A digest outside these prefixes is
    // indexed and then permanently unreachable, which is the worst of both worlds.
    const d = buildConversationDigest({
      messages: run(MIN_MESSAGES_TO_DIGEST), agentId: 'a', spaceId: 'space-work', now: at,
    })!;
    expect(d.path.startsWith('memory/spaces/space-work/')).toBe(true);
    expect(d.path.endsWith('.md')).toBe(true);
  });

  it('falls back to space-home when there is no active space', () => {
    const d = buildConversationDigest({ messages: run(MIN_MESSAGES_TO_DIGEST), agentId: 'a', now: at })!;
    expect(d.path.startsWith('memory/spaces/space-home/')).toBe(true);
  });

  it('marks provenance as observed, never generated', () => {
    // The turns really happened — they ground claims about the conversation. Calling this
    // `generated` would say the opposite, and `generated` never counts as grounding anywhere.
    const d = buildConversationDigest({ messages: run(MIN_MESSAGES_TO_DIGEST), agentId: 'a', now: at })!;
    expect(d.content).toContain('evidence_state: observed');
    expect(d.content).not.toContain('generated');
  });

  it('splits each turn under its own ## heading so chunking can reach it', () => {
    const d = buildConversationDigest({ messages: run(MIN_MESSAGES_TO_DIGEST), agentId: 'a', now: at })!;
    // chunk_text splits on "\n## " — one blob would make the whole file a single chunk.
    expect((d.content.match(/\n## /g) ?? []).length).toBeGreaterThan(5);
  });

  it('names itself from the first real question', () => {
    const d = buildConversationDigest({ messages: run(MIN_MESSAGES_TO_DIGEST), agentId: 'a', now: at })!;
    expect(d.title).toContain('How does the indexer handle short notes?');
  });

  it('reports a watermark so the same turns are never digested twice', () => {
    const msgs = run(MIN_MESSAGES_TO_DIGEST);
    const d = buildConversationDigest({ messages: msgs, agentId: 'a', now: at })!;
    expect(d.throughMessageId).toBe(msgs[msgs.length - 1].id);
    expect(d.messageCount).toBe(msgs.length);
  });

  it('drops tool chrome and reasoning blocks', () => {
    const msgs = [
      ...run(MIN_MESSAGES_TO_DIGEST),
      { id: 't', role: 'bot', content: '[ ⚡ Interfacing ]', isToolCall: true },
      { id: 'r', role: 'bot', content: '<think>private reasoning</think>the visible answer' },
    ];
    const d = buildConversationDigest({ messages: msgs, agentId: 'a', now: at })!;
    expect(d.content).not.toContain('Interfacing');
    expect(d.content).not.toContain('private reasoning');
    expect(d.content).toContain('the visible answer');
  });
});
