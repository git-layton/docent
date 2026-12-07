// Stage 3 — turn older conversation into something the Knowledge Core can retrieve.
//
// Stages 1 and 2 stop the prompt being padded with raw history and reach older turns by relevance
// instead. Both work entirely in memory, which leaves two gaps:
//
//   - the embedding cache dies with the process, so the first recall after every restart
//     re-embeds the backlog;
//   - recall can only ever see the messages still in the store for THIS chat.
//
// Distilling old turns into a markdown file closes both. `write_memory` puts the file on disk, the
// watcher picks it up within ~2s, and the existing indexer chunks and embeds it — after which it
// is reachable through Tier-2 retrieval with scoping, git history, dedup and recency/importance
// ranking already applied. No new Rust command, no second retrieval path.
//
// ── Provenance ───────────────────────────────────────────────────────────────────────────────
// `evidence_state: observed`, never `generated`. A digest records what was actually said in this
// app, which grounds claims about the CONVERSATION; it grounds nothing about the world. Marking
// it `generated` would be wrong in the other direction — the turns are real, not invented.

export interface DigestInput {
  messages: any[];
  agentId: string;
  spaceId?: string | null;
  chatId?: string | null;
  now?: Date;
}

export interface ConversationDigest {
  /** Path relative to the Knowledge Core root. */
  path: string;
  title: string;
  content: string;
  /** Id of the newest message included — the caller's watermark against re-digesting. */
  throughMessageId: string;
  messageCount: number;
}

/** Below this there is nothing worth distilling; the recency window still covers it. */
export const MIN_MESSAGES_TO_DIGEST = 20;

/** Per-message cap inside a digest. Long turns are summarised by truncation, not dropped. */
const PER_MESSAGE_CHARS = 600;

const sanitize = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'conversation';

/** First real sentence of the earliest user message, as the digest's name. */
function titleFor(messages: any[], when: Date): string {
  const firstUser = messages.find(m => m.role === 'user');
  const raw = String(firstUser?.content ?? '').trim().split('\n')[0].slice(0, 70).trim();
  const date = when.toISOString().slice(0, 10);
  return raw ? `${raw} (${date})` : `Conversation ${date}`;
}

/**
 * Build a digest document for a run of older messages.
 *
 * Returns null when there is nothing worth writing, so the caller never has to special-case an
 * empty conversation or a chat that is still short.
 */
export function buildConversationDigest(input: DigestInput): ConversationDigest | null {
  const msgs = (input.messages ?? []).filter(m => String(m?.content ?? '').trim() && !m.isToolCall);
  if (msgs.length < MIN_MESSAGES_TO_DIGEST) return null;

  const now = input.now ?? new Date();
  const title = titleFor(msgs, now);
  const scopeId = input.spaceId || 'space-home';
  const path = `memory/spaces/${scopeId}/conversations/${sanitize(title)}-${now.getTime()}.md`;

  const frontmatter = [
    '---',
    `title: ${JSON.stringify(title)}`,
    `created_at: ${now.toISOString()}`,
    'memory_type: conversation',
    // Read by parse_memory_importance (Rust) into the index's `importance` column.
    'evidence_state: observed',
    'confidence: high',
    `agent_id: ${input.agentId || 'default'}`,
    `scope: ${scopeId}`,
    `chat_id: ${input.chatId ?? ''}`,
    `message_count: ${msgs.length}`,
    'tags: [conversation, transcript-digest]',
    '---',
  ].join('\n');

  // `## ` headings are what chunk_text splits on, so each exchange becomes its own retrievable
  // chunk rather than the whole file collapsing into one blob.
  const body = msgs
    .map(m => {
      const who = m.role === 'bot' ? 'Assistant' : 'User';
      const text = String(m.content ?? '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .trim()
        .slice(0, PER_MESSAGE_CHARS);
      return `## ${who}\n${text}`;
    })
    .join('\n\n');

  return {
    path,
    title,
    content: `${frontmatter}\n\n# ${title}\n\n${body}\n`,
    throughMessageId: String(msgs[msgs.length - 1].id),
    messageCount: msgs.length,
  };
}
