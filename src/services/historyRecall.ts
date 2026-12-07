// Tier 3 — semantic recall over conversation history.
//
// memoryContext.ts opens by naming the architecture this app is built on: MemGPT-style tiers,
// Generative-Agents relevance retrieval, RAPTOR-style consolidation. Tier 1 (an always-on digest)
// and Tier 2 (per-turn retrieval over the Knowledge Core) were both built. Conversation history
// was the hole in the middle of it: no tier owned it, so it was simply dumped by recency until
// the budget ran out.
//
// Measured consequence, on a real 301-message thread: 138,213 characters of history against an
// 89,088-character prompt budget — 1.6x the entire budget, from one chat. Tier 1 and Tier 2
// together contribute about 3,600 characters. The carefully score-gated half of the system was a
// rounding error next to the unmanaged half, and a one-word question shipped 23,078 tokens.
//
// ── Why this ranks in memory instead of querying the index ───────────────────────────────────
// Messages are not files. The existing `search_knowledge_semantic` is scoped by PATH PREFIX over
// `brain_vectors`, which only ever holds .md/.txt under the Knowledge Core, so conversation text
// is invisible to it by construction. Making it visible would mean a `conversation_vectors`
// table, a new Rust command, a new ACL entry, and a second retrieval path to keep in step with
// the first — for data that conversationDigest.ts is already distilling into the real index.
//
// So recall rides on `rank_by_similarity`, which embeds the query and every candidate in ONE
// batch and returns a cosine per candidate. It also fails soft, which is the part that matters
// most: if the embedder is still warming (it loads lazily, seconds on first use), or anything
// throws, recall returns nothing and the turn proceeds on its recency window alone. Recall is an
// improvement to context, never a precondition for answering.

import { invoke } from '@tauri-apps/api/core';

/** Chars of recalled older conversation. Smaller than the recency window: these are fragments. */
export const RECALL_CHARS = 3000;

/** Same cutoff as Tier 2 knowledge retrieval (memoryContext.ts) — one standard, not two. */
const MIN_SCORE = 0.55;

/** Most recent N older messages considered. Bounds a cold cache's first-send cost. */
const MAX_CANDIDATES = 200;

/** Matches topicShift.ts — below this a message is too short to carry a usable topic signal. */
const MIN_MESSAGE_CHARS = 24;

/** embed_text's input cap, as used elsewhere in this codebase. */
const EMBED_CHARS = 2000;

const isTauri = () => !!((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);

// ── One batched call, not one call per message ───────────────────────────────────────────────
// The first version of this cached a vector per message and embedded the misses individually.
// That meant up to 200 SEQUENTIAL IPC round-trips on the first send after launch, each one
// acquiring the global embedder mutex that the background indexer also takes. It was measurably
// slow in exactly the situation it was built to speed up.
//
// `rank_by_similarity` already does the right thing: it embeds [query, ...texts] in a SINGLE
// fastembed batch and returns a cosine per text, holding the mutex once. The mail capability has
// used it this way all along. Re-scoring each turn costs one call over a few hundred short
// strings -- milliseconds -- which is invisible next to generation, and it removes a cache whose
// only purpose was to avoid a cost this never had to pay.

export interface RecalledMessage { msg: any; score: number }

/**
 * Pick the older messages worth re-reading for THIS query.
 *
 * Returns them in the conversation's original order, not by score: a recalled exchange reads as a
 * conversation, and reordering question and answer by relevance would scramble it.
 */
export async function recallOlderMessages(
  query: string,
  older: any[],
  charLimit: number,
): Promise<RecalledMessage[]> {
  const q = (query || '').trim();
  if (!q || charLimit <= 0 || !older?.length || !isTauri()) return [];

  const candidates = older
    .filter(m => String(m?.content ?? '').trim().length >= MIN_MESSAGE_CHARS)
    .slice(-MAX_CANDIDATES);
  if (!candidates.length) return [];

  let scores: number[];
  try {
    scores = await invoke<number[]>('rank_by_similarity', {
      query: q.slice(0, EMBED_CHARS),
      texts: candidates.map(m => String(m.content ?? '').slice(0, EMBED_CHARS)),
    });
  } catch {
    return []; // embedder warming or unavailable — the turn proceeds on its recency window
  }
  if (!Array.isArray(scores) || scores.length !== candidates.length) return [];

  const scored: RecalledMessage[] = [];
  candidates.forEach((msg, i) => {
    if (scores[i] >= MIN_SCORE) scored.push({ msg, score: scores[i] });
  });
  if (!scored.length) return [];

  // Best-scoring first to spend the budget on the strongest matches...
  scored.sort((a, b) => b.score - a.score);
  const picked: RecalledMessage[] = [];
  let budget = charLimit;
  for (const s of scored) {
    const len = String(s.msg.content ?? '').length;
    if (budget - len < 0) break;
    budget -= len;
    picked.push(s);
  }

  // ...then back into conversation order for the model to read.
  const orderIndex = new Map(older.map((m, i) => [m, i]));
  return picked.sort((a, b) => (orderIndex.get(a.msg) ?? 0) - (orderIndex.get(b.msg) ?? 0));
}

/** Render recalled messages as a block that cannot be mistaken for the live conversation. */
export function formatRecalled(recalled: RecalledMessage[]): string {
  if (!recalled.length) return '';
  const lines = recalled.map(r => {
    const who = r.msg.role === 'bot' ? 'You' : 'User';
    return `${who}: ${String(r.msg.content ?? '').trim()}`;
  });
  return [
    `[EARLIER IN THIS CONVERSATION]`,
    `Older messages retrieved because they look relevant to the current question. They are NOT ` +
      `the most recent exchange — do not treat them as what the user just said.`,
    ...lines,
    `[END EARLIER CONVERSATION]`,
  ].join('\n');
}

