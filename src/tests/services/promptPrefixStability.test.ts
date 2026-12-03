import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildSystemPrompt } from '../../services/llm';

// Why this file exists.
//
// The system prompt's opening block used to carry the wall clock, formatted with
// `toLocaleTimeString`, which defaults to including SECONDS. Roughly thirty tokens in, the prompt
// therefore changed on every single send.
//
// llama.cpp reuses its KV cache for the longest COMMON PREFIX between an incoming prompt and a
// cached one, so a value that changes that early invalidates everything after it. Measured on
// Gemma 4 12B before the fix: `sim = 0.000` on every request, 23,078 tokens re-ingested from
// scratch, `prompt eval time = 122514 ms` — two minutes of prefill to then generate six tokens.
// The user experienced it as a loading bubble that never seemed to end.
//
// Nothing about that failure is visible in a normal test run: the prompt is correct, the model
// answers correctly, and only the latency is wrong. So the guard has to be explicit — assert that
// two prompts built at different moments share almost all of their text, and that whatever does
// differ sits at the very end.

const baseArgs = {
  agent: { prompt: 'You are a helpful guide.', tools: {}, driveEnabled: false },
  profile: null,
  userName: 'Alex',
  tasks: [],
  recurringEvents: [],
  canvasContent: null,
  contextLimit: 32768,
  mode: 'chat',
  appSettings: {},
  browserContext: null,
  ambientContext: null,
  toolContext: null,
  memorySummary: null,
  relevantMemory: null,
  graphContext: null,
  knownProcedures: null,
  webRecall: null,
  goal: null,
  projectContext: null,
  voiceProfile: null,
};

/** Length of the longest shared opening run of two strings. */
function commonPrefixLength(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

/** Build the prompt as if the clock read `iso`. */
function promptAt(iso: string): string {
  vi.setSystemTime(new Date(iso));
  return buildSystemPrompt(baseArgs);
}

describe('system prompt prefix stability', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('two sends seconds apart share an identical prefix', () => {
    vi.useFakeTimers();
    // Same minute, different seconds — the exact case that used to reset the cache on every send.
    const a = promptAt('2026-09-20T22:46:05');
    const b = promptAt('2026-09-20T22:46:47');

    expect(a).toBe(b);
  });

  it('two sends minutes apart differ only in a short tail', () => {
    vi.useFakeTimers();
    const a = promptAt('2026-09-20T22:46:00');
    const b = promptAt('2026-09-20T23:11:00');

    expect(a).not.toBe(b);

    // The reusable prefix must be essentially the whole prompt. Before the fix this ratio was
    // ~0.02 (the clock sat ~30 tokens in); the tail now holds only the date/time sentence.
    const shared = commonPrefixLength(a, b);
    expect(shared / a.length).toBeGreaterThan(0.95);
  });

  it('the clock is emitted after every stable instruction block', () => {
    vi.useFakeTimers();
    const prompt = promptAt('2026-09-20T22:46:00');

    const clockAt = prompt.indexOf('[CURRENT DATE/TIME]');
    expect(clockAt).toBeGreaterThan(-1);

    // CITATIONS is the last of the static blocks. Anything volatile must come after it, or it
    // drags every stable section out of the reusable prefix with it.
    expect(clockAt).toBeGreaterThan(prompt.indexOf('[CITATIONS]'));
  });

  it('does not format the time with seconds', () => {
    vi.useFakeTimers();
    const prompt = promptAt('2026-09-20T22:46:37');

    // A clock carrying seconds changes the tail on every send even when nothing else has, which
    // costs a second full prefill for no benefit — nothing here needs second precision.
    expect(prompt).not.toMatch(/\d{1,2}:\d{2}:\d{2}/);
  });
});
