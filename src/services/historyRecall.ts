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
// ── Why embeddings are cached in memory rather than indexed ──────────────────────────────────
// Messages are not files. The existing `search_knowledge_semantic` is scoped by PATH PREFIX over
// `brain_vectors`, which only ever holds .md/.txt under the Knowledge Core, so conversation text
// is invisible to it by construction. The two ways to change that are both worse here:
//
//   - a `conversation_vectors` table needs a new Rust command, a new ACL entry, and a second
//     retrieval path to keep in step with the first;
//   - `rank_by_similarity` re-embeds every candidate on every call, and holds the GLOBAL embedder
//     mutex while it does — the same mutex the background indexer takes per file.
//
// An in-memory cache keyed by message id costs one embed per NEW message and nothing for the rest,
// so steady state is ~1 embed per turn. This mirrors what topicShift.ts already does with
// `embed_text`, including the part that matters most: it fails soft. If the embedder is still
// warming, or anything throws, recall returns nothing and the turn proceeds on its recency window
// alone. Recall is an improvement to context, never a precondition for answering.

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

// Never persisted. Message ids are unique per message, so a stale entry is impossible; the cache
// simply dies with the process, as topicShift's does.
const vectors = new Map<string, number[]>();

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length && i < b.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

async function embed(text: string): Promise<number[] | null> {
  try {
    return await invoke<number[]>('embed_text', { text: text.slice(0, EMBED_CHARS) });
  } catch {
    return null; // still warming, or unavailable — the caller degrades to recency-only
  }
}

/** Vector for a message, from cache or freshly embedded. Returns null if it can't be had. */
async function vectorFor(msg: any): Promise<number[] | null> {
  const id = String(msg?.id ?? '');
  if (!id) return null;
  const hit = vectors.get(id);
  if (hit) return hit;
  const v = await embed(String(msg.content ?? ''));
  if (v) vectors.set(id, v);
  return v;
}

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

  const qv = await embed(q);
  if (!qv) return [];

  const scored: RecalledMessage[] = [];
  for (const msg of candidates) {
    const v = await vectorFor(msg);
    if (!v) continue;
    const score = cosine(qv, v);
    if (score >= MIN_SCORE) scored.push({ msg, score });
  }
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

/** Test seam — the cache is process-global, so tests must be able to reset it. */
export const __resetRecallCacheForTests = () => vectors.clear();
