import { describe, expect, it, vi } from 'vitest';
import { MAX_ROUNDS, runAgentTurn, type TurnHost, type TurnMessage } from '../../services/agentTurn';
import { buildSystemPrompt } from '../../services/llm';

const act = (o: object) => '```forge:action\n' + JSON.stringify(o) + '\n```';
const SEARCH = act({ tool: 'web', op: 'search', query: 'pacers schedule' });
const TASK = act({ tool: 'task', op: 'create', title: 'Buy tickets' });

/** A model that says each line of the script in turn. */
function setup(script: string[], over: Partial<TurnHost> = {}) {
  const seen: TurnMessage[][] = [];
  const stop = new AbortController();
  const host: TurnHost = {
    signal: stop.signal,
    resultChars: 2000,
    generate: vi.fn(async (extra: TurnMessage[]) => { seen.push([...extra]); return script[Math.min(seen.length, script.length) - 1]; }),
    lookUp: vi.fn(async () => ({ text: 'Dec 21 at Lakers', result: '1 result', sources: [{ title: 'S', url: 'https://s' }] })),
    apply: vi.fn(async () => ['Added to-do']),
    update: vi.fn(),
    ...over,
  };
  return { host, seen, stop };
}

describe('runAgentTurn', () => {
  it('gives lookup results back to the model, and shows only the final answer', async () => {
    const { host, seen } = setup([`Let me look.\n${SEARCH}`, 'They play on Dec 21.']);
    const r = await runAgentTurn(host);
    expect(seen[1][1].content).toContain('Dec 21 at Lakers');
    expect(r.content).toBe('They play on Dec 21.');
    expect(r.steps.map(s => [s.kind, s.status])).toEqual([['said', 'done'], ['lookup', 'done']]);
    expect(r.sources).toHaveLength(1);
  });

  it('treats writes after a lookup as untrusted, and before one as trusted', async () => {
    const after = setup([SEARCH, TASK]);
    expect((await runAgentTurn(after.host)).untrusted).toBe(true);
    expect(vi.mocked(after.host.apply).mock.calls[0][1]).toBe(true);
    const before = setup([TASK]);
    await runAgentTurn(before.host);
    expect(vi.mocked(before.host.apply).mock.calls[0][1]).toBe(false);
  });

  it('runs nothing from a reply that was stopped', async () => {
    const { host, stop } = setup([]);
    host.generate = vi.fn(async () => { stop.abort(); return `${TASK}\n${SEARCH}`; });
    expect((await runAgentTurn(host)).aborted).toBe(true);
    expect(host.apply).not.toHaveBeenCalled();
    expect(host.lookUp).not.toHaveBeenCalled();
  });

  it('stops a model that keeps asking for the same thing, or never stops asking', async () => {
    const same = setup([SEARCH]);
    const r = await runAgentTurn(same.host);
    expect(same.host.lookUp).toHaveBeenCalledTimes(1);
    expect(r.content).toMatch(/couldn't put an answer together/);
    let n = 0;
    const endless = setup([]);
    endless.host.generate = vi.fn(async () => act({ tool: 'web', op: 'search', query: `q${n++}` }));
    await runAgentTurn(endless.host);
    expect(endless.host.generate).toHaveBeenCalledTimes(MAX_ROUNDS);
  });

  it('tells the model when a lookup failed instead of ending the turn', async () => {
    const { host, seen } = setup([SEARCH, "I couldn't check."], { lookUp: vi.fn(async () => { throw new Error('offline'); }) });
    const r = await runAgentTurn(host);
    expect(seen[1][1].content).toContain('failed: offline');
    expect(r.steps.some(s => s.status === 'failed')).toBe(true);
    expect(r.content).toBe("I couldn't check.");
  });

  it('gives a malformed tool call one chance to be fixed', async () => {
    const { host } = setup(['```forge:action\n{"tool":"task"}\n```', 'Never mind.']);
    expect((await runAgentTurn(host)).content).toBe('Never mind.');
    expect(host.generate).toHaveBeenCalledTimes(2);
  });
});

it('the prompt lists only the next 10 one-time events, soonest first', () => {
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
  const calendarEvents = [...Array(54).keys()].reverse().map(i => ({ id: `cal-${i}`, title: `Game ${i}`, start: day(i + 1), end: day(i + 1.1), allDay: false }));
  const prompt = buildSystemPrompt({ agent: { prompt: '', tools: {} }, tasks: [], contextLimit: 32_768, calendarEvents });
  expect(prompt.match(/\[id: cal-\d+\]/g)).toEqual([...Array(10).keys()].map(i => `[id: cal-${i}]`));
  expect(prompt).toContain('44 later events');
});

it('the prompt teaches one action format (file changes keep their own, with its own approvals)', () => {
  const prompt = buildSystemPrompt({ agent: { prompt: '', tools: {}, awareOfProfile: true }, profile: 'x', tasks: [], contextLimit: 32_768 });
  expect(prompt.match(/```[a-z_:]+/g)).toEqual(['```forge:action', '```file_op']);
  for (const op of ['"web","op":"search"', '"schedule","op":"follow"', '"event","op":"create"', '"profile","op":"update"']) expect(prompt).toContain(op);
});
