import { expect, it } from 'vitest';
import { forPhone } from '../../services/relayBridge';

it('sends the phone words, never reasoning, tool calls or card code', () => {
  expect(forPhone('<think>secret plan</think>Hello **there**.')).toBe('Hello **there**.');
  expect(forPhone('On it.\n```forge:action\n{"tool":"note","op":"create","title":"x"}\n```'))
    .toBe("On it.\n\nI can't do that from your phone. Ask me again in Docent on your Mac.");
  expect(forPhone('Here you go.\n```event\n{"title":"Dentist"}\n```')).toBe('Here you go.\n\nOpen Docent on your Mac to review it.');
  expect(forPhone('```js\n1\n```')).toBe('```js\n1\n```');
  expect(forPhone(undefined)).toBe('');
});
