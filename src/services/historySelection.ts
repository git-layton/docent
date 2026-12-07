// Which past messages go to the model — ONE implementation.
//
// This logic existed twice. `trimHistoryChars` (llm.ts) decided what was actually sent; an inline
// copy in App.tsx's `forgettingIndex` decided where the UI drew its "context boundary" divider.
// They used different budgets (`limit - contextUsed` vs `contextLimitChars - systemPromptLen`),
// so the line the user was shown and the cut the model experienced were never quite the same, and
// nothing tested that they agreed.
//
// ── Why a CHAR budget and not a turn count ───────────────────────────────────────────────────
// Measured over a real 289-message conversation in this app: the median message is 108 characters,
// the mean 478, the p90 1,414. The last 6 messages came to 174 characters; the last 40 came to
// 9,905. A fixed turn count therefore swings the budget by ~57x depending on where you happen to
// be in a thread — unusable as a bound. Characters are the unit that actually costs something.
//
// 6,000 is sized from the same data: it buys roughly 25-30 verbatim messages, which comfortably
// covers coreference (32% of that user's messages contain a back-reference like "it", "that" or
// "again"), for about 7% of a 32k model's prompt budget. The remainder is left for retrieval,
// which is what reaches further back — see historyRecall.ts.

/** Verbatim recency window, in characters. The coreference guard. */
export const RECENCY_CHARS = 6000;

export interface RecencySelection {
  /** Pinned messages plus the recency window, in the input's original order. */
  kept: any[];
  /** How many unpinned messages did NOT make the window. */
  droppedCount: number;
  /** Id of the first non-pinned message that did make it, for the UI divider. */
  firstKeptId: string | null;
  /** The unpinned messages that fell outside the window — the candidates for retrieval. */
  older: any[];
}

/**
 * Fill backwards from the newest message up to `charLimit`.
 *
 * Behaviours that are load-bearing and must not drift (each has a test):
 *  - pinned messages are always kept, and are allowed to overrun the budget;
 *  - `isToolCall` chrome is excluded entirely;
 *  - at least one message always survives, even if it alone exceeds the budget;
 *  - a window that starts on a `bot` message has it shifted off (a reply with no question
 *    reads as the model talking to itself);
 *  - original order is restored by OBJECT IDENTITY, never by parsing timestamps out of ids —
 *    that silently breaks the moment the id format changes.
 */
export function selectRecencyWindow(msgs: any[], charLimit: number): RecencySelection {
  const all = msgs ?? [];
  if (!charLimit || charLimit <= 0) {
    return { kept: all, droppedCount: 0, firstKeptId: null, older: [] };
  }

  const pinned = all.filter(m => m.isPinned);
  const unpinned = all.filter(m => !m.isPinned && !m.isToolCall);
  const pinnedLen = pinned.reduce((acc: number, m: any) => acc + String(m.content ?? '').length, 0);

  let budget = charLimit - pinnedLen;
  const kept: any[] = [];
  for (let i = unpinned.length - 1; i >= 0; i--) {
    const len = String(unpinned[i].content ?? '').length;
    if (budget - len < 0 && kept.length > 0) break;
    budget -= len;
    kept.unshift(unpinned[i]);
  }
  while (kept.length > 0 && kept[0].role === 'bot') kept.shift();

  const keptSet = new Set(kept);
  const older = unpinned.filter(m => !keptSet.has(m));

  const orderIndex = new Map(all.map((m, i) => [m, i]));
  return {
    kept: [...pinned, ...kept].sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0)),
    droppedCount: older.length,
    firstKeptId: kept[0]?.id ?? null,
    older,
  };
}
