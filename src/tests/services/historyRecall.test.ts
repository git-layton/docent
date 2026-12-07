import { describe, it, expect, beforeEach, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { recallOlderMessages, formatRecalled } from '../../services/historyRecall';

// Tier 3 — recall over messages that fell outside the verbatim recency window.
//
// The property that matters most here is the failure behaviour. Recall improves context; it is
// never a precondition for answering. If the embedder is still warming (it loads lazily and takes
// seconds on first use), or anything throws, the turn must proceed on its recency window rather
// than erroring or hanging. A send path that can be broken by an optional enrichment is worse
// than one with no enrichment at all.

const msg = (id: string, role: string, content: string) => ({ id, role, content });

/** Score each candidate by a predicate, mirroring rank_by_similarity's contract. */
function rankerScoring(scoreOf: (text: string) => number) {
  (invoke as any).mockImplementation((cmd: string, args: any) => {
    if (cmd === 'rank_by_similarity') {
      return Promise.resolve((args.texts as string[]).map(t => scoreOf(t)));
    }
    return Promise.resolve(null);
  });
}

beforeEach(() => {
  (window as any).__TAURI_INTERNALS__ = {};
  vi.clearAllMocks();
});

describe('recallOlderMessages', () => {
  it('returns the older messages that score above the cutoff', async () => {
    // "banana" messages align with a banana query; "weather" ones are orthogonal.
    rankerScoring(t => (t.includes('banana') ? 0.9 : 0.1));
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
    rankerScoring(t => (t.includes('xxxx') ? 0.9 : 0.1));
    const older = [msg('first', 'user', 'xxxx the original question asked here'), msg('second', 'bot', 'xxxx and the answer that followed it')];

    const got = await recallOlderMessages('xxxx', older, 10_000);

    expect(got.map(r => r.msg.id)).toEqual(['first', 'second']);
  });

  it('honours the char budget', async () => {
    rankerScoring(() => 0.9);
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
    rankerScoring(() => 0.1);
    const older = [msg('a', 'user', 'completely unrelated older content here')];

    expect(await recallOlderMessages('query', older, 10_000)).toEqual([]);
  });

  it('is a no-op with no budget, no candidates, or no query', async () => {
    rankerScoring(() => 0.9);
    const older = [msg('a', 'user', 'some older message text here')];

    expect(await recallOlderMessages('q', older, 0)).toEqual([]);
    expect(await recallOlderMessages('q', [], 10_000)).toEqual([]);
    expect(await recallOlderMessages('   ', older, 10_000)).toEqual([]);
  });

  it('scores the whole backlog in ONE call, not one call per message', async () => {
    // The first version awaited an embed per candidate inside a loop: up to 200 sequential IPC
    // round-trips on the first send, each taking the global embedder mutex. That was slow in
    // exactly the situation recall exists to improve.
    rankerScoring(() => 0.9);
    const older = Array.from({ length: 40 }, (_, i) => msg(`m${i}`, 'user', `an older message number ${i} with enough text`));

    await recallOlderMessages('some query', older, 10_000);

    const rankCalls = (invoke as any).mock.calls.filter((c: any[]) => c[0] === 'rank_by_similarity');
    expect(rankCalls).toHaveLength(1);
    expect(rankCalls[0][1].texts).toHaveLength(40);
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
