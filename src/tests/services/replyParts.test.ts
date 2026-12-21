import { describe, expect, it } from 'vitest';
import { plainReply, replyReasoning, splitReply, visibleReply, visibleStream } from '../../services/replyParts';
import { parseAgentActions, stripActionBlocks } from '../../services/agentActions';

// The shape of the reply that started this work: raw reasoning, a raw action block, then a claim.
const BAD_REPLY = `<think>
The user has DAZN and is in local Indiana time. I should add the games.
</think>

I can do that.

\`\`\`forge:action
{"tool":"event","op":"create","type":"date","title":"Indiana Pacers vs. Cleveland Cavaliers","dueDate":"2026-12-22"}
\`\`\`

Want me to fetch the full schedule?`;

describe('splitReply', () => {
  it('separates reasoning, text and actions', () => {
    expect(splitReply(BAD_REPLY).map(p => p.kind)).toEqual(['reasoning', 'text', 'action', 'text']);
    expect(visibleReply(BAD_REPLY)).toBe('I can do that.\n\nWant me to fetch the full schedule?');
    expect(replyReasoning(BAD_REPLY)).toMatchObject({ open: false, text: expect.stringContaining('DAZN') });
  });

  it('loses nothing: the parts add back up to the original', () => {
    for (const s of [BAD_REPLY, 'a\n```js\nlet x = "<think>";\n```\nb', '{"tool":"web","op":"search","query":"x"}\nok', 'plan</think>answer']) {
      expect(splitReply(s).map(p => p.raw).join('')).toBe(s);
    }
  });

  it('never shows any part of a tool call or reasoning at any point while streaming', () => {
    for (let i = 0; i <= BAD_REPLY.length; i++) {
      const shown = visibleReply(BAD_REPLY.slice(0, i), true);
      expect(shown).not.toMatch(/[`{<]|forge|DAZN|tool/);
    }
  });

  it.each([
    ['a mislabelled fence', '```json\n{"tool":"web","op":"search","query":"x"}\n```'],
    ['a bare object', '{"tool":"web","op":"search","query":"x"}'],
    ['a <tool_call> tag', '<tool_call>\n{"name":"web_search","arguments":{"query":"x"}}\n</tool_call>'],
  ])('hides and still understands %s', (_name, block) => {
    expect(visibleReply(`Looking.\n${block}\nDone.`)).toBe('Looking.\n\nDone.');
    expect(parseAgentActions(block)).toEqual([{ tool: 'web', op: 'search', query: 'x' }]);
  });

  it('leaves ordinary code and JSON alone, including code that mentions <think>', () => {
    const code = 'Use this:\n```js\nconst tag = "<think>";\n```\nand\n```json\n{"name":"docent"}\n```';
    expect(visibleReply(code)).toBe(code);
    expect(stripActionBlocks(code)).toBe(code);
  });

  it('treats text before a lone closing tag as reasoning', () => {
    expect(visibleReply('Hmm, let me see.\n</think>\n\nIt is Tuesday.')).toBe('It is Tuesday.');
  });

  it('does not run an action the model only wrote in its reasoning', () => {
    expect(parseAgentActions('<think>\n```forge:action\n{"tool":"note","op":"create","title":"x"}\n```\n</think>\nNo.')).toEqual([]);
  });

  it('does not run half an action', () => {
    expect(parseAgentActions('```forge:action\n{"tool":"note","op":"create","title":"x"}')).toEqual([]);
  });
});

it('plainReply drops card blocks but keeps code', () => {
  expect(plainReply('Here.\n```event\n{"title":"x"}\n```\n```js\n1\n```')).toBe('Here.\n\n```js\n1\n```');
});

it('visibleStream sends the phone only what should be read, once', () => {
  const next = visibleStream();
  let got = '';
  for (const c of BAD_REPLY) got += next(c);
  expect(got).toBe(visibleReply(BAD_REPLY));
});
