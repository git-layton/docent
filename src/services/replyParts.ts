// One place that decides what in a model's reply is reasoning, what is an action, and what is text.
//
// Rendering, Copy, Read aloud, Turn into task and the phone all read replies, and each used to do its
// own (or no) clean-up, so raw <think> text and ```forge:action blocks leaked through whichever one
// was missing a case. They now share this.
//
// It also has to be right mid-stream: half of an action block must not flash on screen as text.

export type ReplyPart =
  | { kind: 'text'; raw: string }
  | { kind: 'reasoning'; raw: string; text: string; open: boolean }
  /** A tool call. `open` = still being written, so `body` is incomplete and must not be parsed. */
  | { kind: 'action'; raw: string; body: string; open: boolean };

/** Parse JSON tolerantly, escaping raw newlines inside strings. */
export function parseTolerantJson(text: string): any {
  return JSON.parse(text.replace(/"([^"\\]*(\\.[^"\\]*)*)"/g, m => m.replace(/\n/g, '\\n').replace(/\r/g, '\\r')));
}

/** The tool calls in an action body, in the app's {tool, op, …} shape where that can be worked out. */
export function toolCallsIn(body: string): Record<string, any>[] {
  try {
    const parsed = parseTolerantJson(body.trim());
    return (Array.isArray(parsed) ? parsed : [parsed]).filter(x => x && typeof x === 'object').map(call => {
      // The shape many local models were trained on: {"name":"web_search","arguments":{…}}.
      if (typeof call.tool === 'string' || typeof call.name !== 'string' || typeof call.arguments !== 'object') return call;
      const [tool, op] = call.name.split(/[._]/);
      return { ...call.arguments, tool, op };
    });
  } catch {
    return [];
  }
}

function isToolCall(body: string): boolean {
  const calls = toolCallsIn(body);
  return calls.length > 0 && calls.every(c => typeof c.tool === 'string');
}

const looksLikeToolCall = (body: string) => /^\s*\[?\s*\{\s*"(tool|op)"/.test(body);

/** Index just past the JSON object starting at `from`, or -1 if it isn't finished. */
function endOfJson(s: string, from: number): number {
  let depth = 0;
  let inString = false;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') depth++;
    else if ((c === '}' || c === ']') && --depth === 0) return i + 1;
  }
  return -1;
}

// Whatever starts first wins, so a <think> inside a code sample stays part of the sample.
const OPENERS = /<think(?:ing)?>|<tool_call>|```([\w:+.-]*)[ \t]*\n?|^[ \t]*\{\s*"tool"\s*:/gim;

export function splitReply(content: unknown): ReplyPart[] {
  let s = typeof content === 'string' ? content : '';
  const parts: ReplyPart[] = [];
  const text = (raw: string) => {
    if (!raw) return;
    const last = parts[parts.length - 1];
    if (last?.kind === 'text') last.raw += raw;
    else parts.push({ kind: 'text', raw });
  };

  // Some chat templates open the thinking block themselves, so only the closing tag arrives.
  const close = /<\/think(?:ing)?>/i.exec(s);
  const open = /<think(?:ing)?>/i.exec(s);
  if (close && (!open || close.index < open.index) && !s.slice(0, close.index).includes('```')) {
    const end = close.index + close[0].length;
    parts.push({ kind: 'reasoning', raw: s.slice(0, end), text: s.slice(0, close.index).trim(), open: false });
    s = s.slice(end);
  }

  let at = 0;
  const re = new RegExp(OPENERS);
  for (let m = re.exec(s); m; m = re.exec(s)) {
    text(s.slice(at, m.index));
    const bodyAt = m.index + m[0].length;
    const tag = m[0].trimStart().toLowerCase();
    let end: number;

    if (tag.startsWith('<think')) {
      const c = /<\/think(?:ing)?>/i.exec(s.slice(bodyAt));
      end = c ? bodyAt + c.index + c[0].length : s.length;
      parts.push({ kind: 'reasoning', raw: s.slice(m.index, end), text: s.slice(bodyAt, c ? bodyAt + c.index : end).trim(), open: !c });
    } else if (tag === '<tool_call>') {
      const c = s.toLowerCase().indexOf('</tool_call>', bodyAt);
      end = c < 0 ? s.length : c + '</tool_call>'.length;
      parts.push({ kind: 'action', raw: s.slice(m.index, end), body: s.slice(bodyAt, c < 0 ? end : c), open: c < 0 });
    } else if (tag.startsWith('```')) {
      const c = s.indexOf('```', bodyAt);
      end = c < 0 ? s.length : c + 3;
      const raw = s.slice(m.index, end);
      const body = s.slice(bodyAt, c < 0 ? end : c);
      const named = (m[1] ?? '').toLowerCase().startsWith('forge');
      // Any fence whose body is a tool call counts, whatever it was labelled. Models drift.
      if (named || (c < 0 ? looksLikeToolCall(body) : isToolCall(body))) parts.push({ kind: 'action', raw, body, open: c < 0 });
      else text(raw);
    } else {
      // A bare {"tool": …} on its own line.
      const start = m.index + m[0].indexOf('{');
      const e = endOfJson(s, start);
      end = e < 0 ? s.length : e;
      const body = s.slice(start, end);
      if (e < 0 || isToolCall(body)) parts.push({ kind: 'action', raw: s.slice(m.index, end), body, open: e < 0 });
      else text(s.slice(m.index, end));
    }
    at = end;
    re.lastIndex = end;
  }
  text(s.slice(at));
  return parts;
}

/** The start of a fence, tag or tool call that hasn't finished arriving: "``", "```for", "<thi". */
const HALF_WRITTEN = /(?:`{1,3}(?:f(?:o(?:r(?:g(?:e(?::\w*)?)?)?)?)?)?|<\/?(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?)?|o(?:o(?:l(?:_\w*)?)?)?)?)?|(?:^|\n)[ \t]*\{\s*(?:"t?o?o?l?"?)?\s*)$/i;

const BLANK_EDGES = /^(?:[ \t]*\n)+|\s+$/g;

/** Rejoin what's left after something was taken out, without touching blank lines inside the text. */
function rejoin(pieces: string[]): string {
  return pieces.map(p => p.replace(BLANK_EDGES, '')).filter(p => p.trim()).join('\n\n').trim();
}

/** What a person should see of a reply: no reasoning, no tool calls. */
export function visibleReply(content: unknown, streaming = false): string {
  const parts = splitReply(content);
  const texts = parts.filter(p => p.kind === 'text').map(p => p.raw);
  if (streaming && parts[parts.length - 1]?.kind === 'text') texts.push(texts.pop()!.replace(HALF_WRITTEN, ''));
  return rejoin(texts);
}

export function replyReasoning(content: unknown): { text: string; open: boolean } | null {
  const found = splitReply(content).filter((p): p is Extract<ReplyPart, { kind: 'reasoning' }> => p.kind === 'reasoning');
  const text = found.map(p => p.text).filter(Boolean).join('\n\n');
  return text ? { text, open: found[found.length - 1].open } : null;
}

/** The reply minus its reasoning, tool calls included: what the model is shown of its own last message. */
export function withoutReasoning(content: unknown): string {
  return rejoin(splitReply(content).filter(p => p.kind !== 'reasoning').map(p => p.raw));
}

/** The reply minus its tool calls, reasoning included. */
export function withoutActions(content: unknown): string {
  const kept: string[] = [''];
  for (const p of splitReply(content)) {
    if (p.kind === 'action') kept.push('');
    else kept[kept.length - 1] += p.raw;
  }
  return rejoin(kept);
}

/** Blocks the app draws as cards (a draft event, a file change), written into the reply by the model. */
const CARD_LANGS = 'task|todo|profile|save|event|event_update|event_delete|file_op|slack_post|gmail_draft|gus_create|gcal_event|gcal_update|gcal_delete';
const CARD_BLOCK = new RegExp('```(?:' + CARD_LANGS + ')[ \\t]*\\n[\\s\\S]*?```', 'g');

export function cardBlocks(text: string): string[] {
  return text.match(CARD_BLOCK) ?? [];
}

/** The first code or document in a reply, for the canvas. `done` = its closing fence has arrived. */
export function canvasBlock(content: unknown, streaming = false): { lang: string; code: string; done: boolean } | null {
  const text = visibleReply(content, streaming).split(CARD_BLOCK).join('');
  const m = /```([a-zA-Z_]*)\n([\s\S]*?)(```|$)/.exec(text);
  if (!m || new RegExp(`^(?:${CARD_LANGS})$`).test(m[1].toLowerCase())) return null;
  return { lang: m[1].toLowerCase(), code: m[2], done: m[3] === '```' };
}

/** Only the words, for Copy, Read aloud and Turn into task. */
export function plainReply(content: unknown): string {
  return rejoin(visibleReply(content).split(CARD_BLOCK));
}

/**
 * Turns a raw token stream into only its visible part. Feed it each chunk; it returns the new text
 * that is safe to show (often '' while the model is thinking or writing an action).
 */
export function visibleStream(): (chunk: string) => string {
  let raw = '';
  let sent = '';
  return chunk => {
    raw += chunk;
    const now = visibleReply(raw, true);
    if (!now.startsWith(sent)) return ''; // reflowed; the finished reply will correct it
    const fresh = now.slice(sent.length);
    sent = now;
    return fresh;
  };
}
