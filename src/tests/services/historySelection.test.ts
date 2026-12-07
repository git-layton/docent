import { describe, it, expect } from 'vitest';
import { selectRecencyWindow, RECENCY_CHARS } from '../../services/historySelection';
import { trimHistoryChars } from '../../services/llm';
import { charBudget } from '../../services/llm';

// The packing rule used to exist twice — once in llm.ts (what the model actually received) and
// once inline in App.tsx's `forgettingIndex` (where the UI drew its "context boundary"). They ran
// on different budgets, so the line shown to the user and the cut the model experienced were
// never the same thing, and nothing asserted that they agreed. These tests pin the one
// implementation both now call.

const user = (id: string, content: string, extra: any = {}) => ({ id, role: 'user', content, ...extra });
const bot = (id: string, content: string, extra: any = {}) => ({ id, role: 'bot', content, ...extra });

describe('selectRecencyWindow', () => {
  it('keeps the newest messages up to the char budget', () => {
    const msgs = [user('a', 'x'.repeat(50)), user('b', 'y'.repeat(50)), user('c', 'z'.repeat(50))];
    const { kept } = selectRecencyWindow(msgs, 110);
    expect(kept.map(m => m.id)).toEqual(['b', 'c']);
  });

  it('drops a bot message left stranded at the front of the window', () => {
    // Budget fits b and c, but b is a reply — shipping it without its question reads as the
    // model having said something unprompted.
    const msgs = [user('a', 'x'.repeat(50)), bot('b', 'y'.repeat(50)), user('c', 'z'.repeat(50))];
    expect(selectRecencyWindow(msgs, 110).kept.map(m => m.id)).toEqual(['c']);
  });

  it('restores chronological order rather than newest-first', () => {
    const msgs = [user('a', 'aa'), bot('b', 'bb'), user('c', 'cc')];
    const { kept } = selectRecencyWindow(msgs, 10_000);
    expect(kept.map(m => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('always keeps pinned messages, even past the budget', () => {
    const msgs = [user('pin', 'p'.repeat(400), { isPinned: true }), user('new', 'n'.repeat(50))];
    const { kept } = selectRecencyWindow(msgs, 100);
    expect(kept.map(m => m.id)).toContain('pin');
  });

  it('excludes tool-call chrome entirely', () => {
    const msgs = [user('a', 'real'), bot('t', '[ tool ]', { isToolCall: true }), bot('b', 'answer')];
    const { kept } = selectRecencyWindow(msgs, 10_000);
    expect(kept.map(m => m.id)).toEqual(['a', 'b']);
  });

  it('keeps at least one message even when it alone blows the budget', () => {
    const { kept } = selectRecencyWindow([user('big', 'x'.repeat(50_000))], 100);
    expect(kept).toHaveLength(1);
  });

  it('never opens the window on a bot reply', () => {
    // A reply with no question in front of it reads as the model talking to itself.
    const msgs = [user('a', 'x'.repeat(80)), bot('b', 'y'.repeat(60)), user('c', 'z'.repeat(30))];
    const { kept } = selectRecencyWindow(msgs, 95);
    expect(kept[0]?.role).not.toBe('bot');
  });

  it('reports the messages that fell outside as retrieval candidates', () => {
    const msgs = [user('old1', 'x'.repeat(100)), user('old2', 'y'.repeat(100)), user('new', 'z')];
    const { kept, older, droppedCount } = selectRecencyWindow(msgs, 50);
    expect(kept.map(m => m.id)).toEqual(['new']);
    expect(older.map(m => m.id)).toEqual(['old1', 'old2']);
    expect(droppedCount).toBe(2);
  });

  it('reports nothing dropped when everything fits', () => {
    const { droppedCount, older } = selectRecencyWindow([user('a', 'hi')], 10_000);
    expect(droppedCount).toBe(0);
    expect(older).toEqual([]);
  });

  it('orders by object identity, not by parsing ids', () => {
    // Ids here sort the wrong way on purpose: ordering must come from array position.
    const msgs = [user('z-first', 'aa'), user('a-second', 'bb')];
    const { kept } = selectRecencyWindow(msgs, 10_000);
    expect(kept.map(m => m.id)).toEqual(['z-first', 'a-second']);
  });
});

describe('the UI divider and the model see the same cut', () => {
  it('forgettingIndex and the packer agree on one input', () => {
    // This is the drift that existed and was untested: App.tsx budgeted with
    // `charBudget - systemPromptLen` while llm.ts budgeted with `limit - contextUsed`.
    const msgs = Array.from({ length: 60 }, (_, i) =>
      i % 2 === 0 ? user(`u${i}`, 'q'.repeat(300)) : bot(`b${i}`, 'a'.repeat(300)),
    );
    const budget = Math.min(RECENCY_CHARS, 20_000);

    const { kept, firstKeptId } = selectRecencyWindow(msgs, budget);
    const dividerAt = msgs.findIndex(m => m.id === firstKeptId);

    // Everything from the divider forward (minus tool chrome) is exactly what gets sent.
    expect(msgs.slice(dividerAt).filter(m => !m.isToolCall).map(m => m.id))
      .toEqual(kept.map(m => m.id));
  });

  it('trimHistoryChars still returns what it always did', () => {
    const msgs = [user('a', 'x'.repeat(50)), bot('b', 'y'.repeat(50)), user('c', 'z'.repeat(50))];
    expect(trimHistoryChars(msgs, 110)).toEqual(selectRecencyWindow(msgs, 110).kept);
  });
});

describe('the recency window is a small slice of the prompt budget', () => {
  it('leaves most of a 32k window for everything else', () => {
    // The whole point: history used to take ALL the residual budget. On a 32k model that was
    // ~89k chars of conversation on a one-word question.
    expect(RECENCY_CHARS).toBeLessThan(charBudget(32768) * 0.15);
  });
});
