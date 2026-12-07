import { describe, it, expect, beforeEach, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  recallOlderMessages,
  formatRecalled,
  __resetRecallCacheForTests,
} from '../../services/historyRecall';

// Tier 3 — recall over messages that fell outside the verbatim recency window.
//
// The property that matters most here is the failure behaviour. Recall improves context; it is
// never a precondition for answering. If the embedder is still warming (it loads lazily and takes
// seconds on first use), or anything throws, the turn must proceed on its recency window rather
// than erroring or hanging. A send path that can be broken by an optional enrichment is worse
// than one with no enrichment at all.

const msg = (id: string, role: string, content: string) => ({ id, role, content });

/** Pretend the embedder maps each text to a point on a circle, so cosine is controllable. */
function embedderReturning(byText: (t: string) => number[]) {
  (invoke as any).mockImplementation((cmd: string, args: any) => {
    if (cmd === 'embed_text') return Promise.resolve(byText(String(args.text)));
    return Promise.resolve(null);
  });
}

beforeEach(() => {
  __resetRecallCacheForTests();
  (window as any).__TAURI_INTERNALS__ = {};
  vi.clearAllMocks();
});

describe('recallOlderMessages', () => {
  it('returns the older messages that score above the cutoff', async () => {
    // "banana" messages align with a banana query; "weather" ones are orthogonal.
    embedderReturning(t => (t.includes('banana') ? [1, 0] : [0, 1]));
    const older = [
      msg('o1', 'user', 'what do you know about banana bread recipes'),
      msg('o2', 'user', 'the weather tomorrow looks cold and wet outside'),
      msg('o3', 'bot', 'banana bread needs very ripe bananas to taste right'),
    ];

    const got = await recallOlderMessages('tell me about banana bread', older, 10_000);

    expect(got.map(r => r.msg.id)).toEqual(['o1', 'o3']);
  });

  it('returns recalled messages in conversation order, not by score', async () => {
    // A recalled exchange has to read as a conversation; ordering by relevance scrambles it.
    embedderReturning(t => (t.includes('x') ? [1, 0] : [0, 1]));
    const older = [msg('first', 'user', 'xxxx the original question asked here'), msg('second', 'bot', 'xxxx and the answer that followed it')];

    const got = await recallOlderMessages('xxxx', older, 10_000);

    expect(got.map(r => r.msg.id)).toEqual(['first', 'second']);
  });

  it('honours the char budget', async () => {
    embedderReturning(() => [1, 0]);
    const older = [
      msg('a', 'user', 'a'.repeat(400)),
      msg('b', 'user', 'b'.repeat(400)),
      msg('c', 'user', 'c'.repeat(400)),
    ];

    const got = await recallOlderMessages('anything', older, 900);

    expect(got.length).toBeLessThanOrEqual(2);
    const total = got.reduce((n, r) => n + String(r.msg.content).length, 0);
    expect(total).toBeLessThanOrEqual(900);
  });

  it('returns nothing when the embedder is unavailable, rather than throwing', async () => {
    // The warming case. This must not break the send path.
    (invoke as any).mockRejectedValue(new Error('embedder still loading'));

    await expect(
      recallOlderMessages('anything', [msg('a', 'user', 'some older message text here')], 10_000),
    ).resolves.toEqual([]);
  });

  it('returns nothing when no message clears the cutoff', async () => {
    embedderReturning(t => (t.includes('query') ? [1, 0] : [0, 1]));
    const older = [msg('a', 'user', 'completely unrelated older content here')];

    expect(await recallOlderMessages('query', older, 10_000)).toEqual([]);
  });

  it('is a no-op with no budget, no candidates, or no query', async () => {
    embedderReturning(() => [1, 0]);
    const older = [msg('a', 'user', 'some older message text here')];

    expect(await recallOlderMessages('q', older, 0)).toEqual([]);
    expect(await recallOlderMessages('q', [], 10_000)).toEqual([]);
    expect(await recallOlderMessages('   ', older, 10_000)).toEqual([]);
  });

  it('embeds each message once and reuses it on later turns', async () => {
    // The whole reason the cache exists: without it every turn re-embeds the entire backlog.
    embedderReturning(() => [1, 0]);
    const older = [msg('a', 'user', 'a stable older message that persists'), msg('b', 'user', 'another older message long enough to count')];

    await recallOlderMessages('first query', older, 10_000);
    const afterFirst = (invoke as any).mock.calls.length;

    await recallOlderMessages('second query', older, 10_000);
    const afterSecond = (invoke as any).mock.calls.length;

    // Second turn embeds only the new query, not the two cached messages.
    expect(afterFirst).toBe(3); // query + 2 messages
    expect(afterSecond - afterFirst).toBe(1);
  });
});

describe('formatRecalled', () => {
  it('is empty when nothing was recalled', () => {
    expect(formatRecalled([])).toBe('');
  });

  it('labels the block so it cannot be mistaken for the latest message', () => {
    const out = formatRecalled([{ msg: msg('a', 'user', 'older thing'), score: 0.9 }]);

    expect(out).toContain('[EARLIER IN THIS CONVERSATION]');
    expect(out).toMatch(/not.*the most recent/i);
    expect(out).toContain('older thing');
  });
});
