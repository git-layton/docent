import { describe, it, expect } from 'vitest';

// Reasoning models reply in two channels: `reasoning_content` (the thinking) and `content` (the
// answer). Docent folds the first into <think>…</think> so the UI can collapse it.
//
// Three defects in that fold made a turn render as nothing at all — a thinking box that had
// stopped animating, no answer under it, and no error. Reported as "it's thinking and never
// showing the response, like think recognition is broken".
//
// These tests reproduce the stream shapes rather than the UI, because the shapes are what the
// renderer could not survive.

/** The delta-folding rule from streamChat, isolated so the stream shapes can be exercised. */
function foldDeltas(deltas: Array<{ reasoning_content?: string; content?: string }>): {
  text: string;
  sawContent: boolean;
} {
  let text = '';
  let isReasoning = false;
  let sawContent = false;
  for (const d of deltas) {
    let chunk = '';
    if (d.reasoning_content) {
      if (!isReasoning) {
        isReasoning = true;
        chunk = '<think>\n' + d.reasoning_content;
      } else {
        chunk += d.reasoning_content;
      }
    }
    if (d.content) {
      sawContent = true;
      if (isReasoning) {
        isReasoning = false;
        chunk += '\n</think>\n\n' + d.content;
      } else {
        chunk += d.content;
      }
    }
    text += chunk;
  }
  if (isReasoning) text += '\n</think>\n';
  return { text, sawContent };
}

/** The renderer's split, as App.tsx performs it. */
function render(rawText: string, isStreaming: boolean): { thinking: string | null; display: string } {
  let display = rawText;
  let thinking: string | null = null;
  const m = rawText.match(/<think>([\s\S]*?)(?:<\/think>|$)/i);
  if (m) {
    thinking = m[1].trim();
    display = rawText.replace(/<think>[\s\S]*?(?:<\/think>|$)/i, '').trim();
    if (!display && !isStreaming && thinking) display = '_(cut off while thinking)_';
  }
  return { thinking, display };
}

describe('reasoning stream folding', () => {
  it('keeps the answer when one delta carries BOTH reasoning and content', () => {
    // The transition chunk. Under the old `else if (content)` the answer half was dropped — the
    // first characters of every reply from a reasoning model, lost silently.
    const { text } = foldDeltas([
      { reasoning_content: 'The user wants a word. ' },
      { reasoning_content: 'Just one.', content: 'ban' },
      { content: 'ana' },
    ]);

    expect(text).toContain('banana');
    expect(render(text, false).display).toBe('banana');
  });

  it('closes the think block when the stream ends mid-thought', () => {
    // Model spent its remaining context reasoning and never answered.
    const { text, sawContent } = foldDeltas([
      { reasoning_content: 'Let me work through this carefully' },
    ]);

    expect(sawContent).toBe(false);
    expect(text).toContain('</think>');
  });

  it('never renders a finished turn as nothing', () => {
    // The exact failure. An unclosed <think> makes the renderer's pattern run to end-of-string,
    // so the whole message is stripped and the user is left with a silent box.
    const truncated = '<think>\nstill reasoning about it';

    const streaming = render(truncated, true);
    expect(streaming.display).toBe(''); // correct while in flight — the box IS the message

    const finished = render(truncated, false);
    expect(finished.thinking).toBe('still reasoning about it');
    expect(finished.display).not.toBe('');
  });

  it('leaves an ordinary non-reasoning reply untouched', () => {
    const { text, sawContent } = foldDeltas([{ content: 'Hello' }, { content: ' there' }]);

    expect(sawContent).toBe(true);
    expect(text).toBe('Hello there');
    expect(render(text, false).thinking).toBeNull();
  });
});
