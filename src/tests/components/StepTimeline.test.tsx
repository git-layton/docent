import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StepTimeline } from '../../components/ui/StepTimeline';
import { timelineSummary, timelineSteps } from '../../services/turnSteps';
import { ActivityTrail } from '../../components/ui/ActivityTrail';
import { useReceiptStore } from '../../services/receipts';
import { useChatStore } from '../../store/useChatStore';
import type { TurnStep } from '../../services/agentTurn';

const step = (o: Partial<TurnStep>): TurnStep => ({ id: Math.random().toString(), kind: 'lookup', label: 'Searched the web', status: 'done', ...o });
const ACTION = '```forge:action\n{"tool":"event","op":"create","title":"Fake game"}\n```';

beforeEach(() => useChatStore.getState().setTurnStage(''));
afterEach(cleanup);

describe('while working', () => {
  it('shows each step, what it asked for and what came back', () => {
    render(<StepTimeline msg={{ isStreaming: true, content: '', steps: [
      step({ detail: 'pacers', result: '5 results' }), step({ label: 'Looking up the schedule', detail: 'Pacers', status: 'running' }),
    ] }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Searched the web “pacers”· 5 results');
    expect(screen.getByRole('status')).toHaveTextContent('Looking up the schedule “Pacers”');
  });

  it('says what it is doing between steps, in plain words', () => {
    useChatStore.getState().setTurnStage('sending to model');
    render(<StepTimeline msg={{ isStreaming: true, content: '' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Thinking…');
  });

  it('shows the latest reasoning, and never a half-written tool call', () => {
    const { rerender } = render(<StepTimeline msg={{ isStreaming: true, content: '<think>They have DAZN' }} />);
    expect(screen.getByText('They have DAZN')).toBeInTheDocument();
    rerender(<StepTimeline msg={{ isStreaming: true, content: '```forge:action\n{"tool":"sch' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Working out what to do');
    expect(screen.queryByText(/forge/)).toBeNull();
  });
});

describe('once answered', () => {
  const msg = { content: 'Done.', steps: [
    step({ kind: 'reasoning', label: 'Reasoning', text: 'Long thoughts' }), step({ detail: 'pacers', result: '5 results' }), step({ label: 'Looked up the schedule', result: '54 games found' }),
  ] };

  it('folds to one line that opens again', () => {
    render(<StepTimeline msg={msg} />);
    const line = screen.getByRole('button', { name: '2 steps · 54 games found' });
    expect(screen.queryByText('Looked up the schedule')).toBeNull();
    fireEvent.click(line);
    expect(screen.getByText('Looked up the schedule')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reasoning' }));
    expect(screen.getByText('Long thoughts')).toBeInTheDocument();
  });

  it('shows nothing for a plain answer', () => {
    const { container } = render(<StepTimeline msg={{ content: 'Hi.' }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('leaves finished actions to their receipts, but keeps anything the receipts do not cover', () => {
    const { id } = useReceiptStore.getState().record({ surface: 'tasks', action: 'Added to-do “Milk”', summary: 'Add to-do “Milk”' });
    const added = step({ kind: 'action', label: 'Added to-do “Milk”' });
    const { container, rerender } = render(<StepTimeline msg={{ content: 'Done.', steps: [added], receiptIds: [id] }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<StepTimeline msg={{ content: 'Done.', steps: [added], receiptIds: ['gone'] }} />);
    expect(screen.getByRole('button', { name: 'Added to-do “Milk”' })).toBeInTheDocument();
    cleanup();
    render(<ActivityTrail receiptIds={[id]} />);
    expect(screen.getAllByText(/Milk/)).toHaveLength(1);
  });

  it('says an old tool call was not run', () => {
    render(<StepTimeline msg={{ content: `I've added it.\n${ACTION}` }} />);
    expect(screen.getByRole('button', { name: 'Not run · Fake game' })).toBeInTheDocument();
  });

  it('does not leave an interrupted step running, and counts what failed', () => {
    expect(timelineSteps({ content: '', steps: [step({ status: 'running' })] })[0]).toMatchObject({ status: 'failed', result: 'stopped' });
    expect(timelineSummary([step({}), step({ status: 'failed', result: "didn't work" }), step({ result: '3 results' })])).toBe("3 steps · 1 didn't work · 3 results");
  });
});
