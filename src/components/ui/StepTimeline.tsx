import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { DocentMark } from './DocentMark';
import { MindReadingIndicator } from './MindReadingIndicator';
import { TypingIndicator } from './TypingIndicator';
import type { TurnStep } from '../../services/agentTurn';
import { timelineSteps, timelineSummary } from '../../services/turnSteps';
import { visibleReply } from '../../services/replyParts';
import { useReceiptStore } from '../../services/receipts';

/**
 * What Docent did to get to a reply, one quiet line per step.
 *
 * Open while it works, because watching it work is the point. Once the answer is there it folds to a
 * single line that can be opened again: the steps are saved with the message, so "where did you get
 * that?" still has an answer next week. Receipts and undo are ActivityTrail's job, under the reply.
 */
export function StepTimeline({ msg }: { msg: any }) {
  const [open, setOpen] = useState(false);
  const live = !!msg.isStreaming;
  const receipts = useReceiptStore(s => s.receipts.filter(r => msg.receiptIds?.includes(r.id)).length);
  const steps = timelineSteps(msg);
  const answering = live && !!visibleReply(msg.content, true);

  if (live && !answering) {
    const busy = steps.some(s => s.status === 'running');
    return (
      <div role="status" className="flex flex-col gap-1.5">
        {steps.map(s => <Step key={s.id} step={s} live />)}
        {/* Between steps the model itself is working: name that too, so there is never a silent gap. */}
        {!busy && <Waiting />}
      </div>
    );
  }
  // Nothing but finished actions: their receipts under the reply already say it, with Undo.
  if (!live && receipts >= steps.length && steps.every(s => s.kind === 'action' && s.status === 'done')) return null;

  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        className="-ml-1 flex max-w-full items-center gap-2 rounded-md px-1 py-0.5 text-left text-[12px] text-ink-3 transition-colors hover:text-ink-2"
      >
        <DocentMark className="h-4 w-4 shrink-0" />
        <span className="truncate">{timelineSummary(steps)}</span>
        <ChevronRight className={`h-3 w-3 shrink-0 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div className="ml-[7px] mt-1.5 flex flex-col gap-1.5 border-l border-edge pl-4">
          {steps.map(s => <Step key={s.id} step={s} />)}
        </div>
      )}
    </div>
  );
}

function Waiting() {
  return <MindReadingIndicator fallback={<TypingIndicator inline />} />;
}

function Step({ step, live = false }: { step: TurnStep; live?: boolean }) {
  const running = step.status === 'running';
  if (step.kind === 'reasoning') return <Reasoning step={step} live={live} />;
  if (step.kind === 'said') {
    return <p className={`text-[12px] leading-relaxed text-ink-2 ${live ? 'pl-6' : ''}`}>{step.label}</p>;
  }
  return (
    <div className="flex min-w-0 items-center gap-2 text-[12px]">
      {live && <Mark running={running} />}
      <span className="min-w-0 truncate" title={[step.label, step.detail].filter(Boolean).join(': ')}>
        <span className={running ? 'text-ink' : 'text-ink-2'}>{step.label}</span>
        {step.detail && <span className="text-ink-3"> {step.kind === 'lookup' ? `“${step.detail}”` : step.detail}</span>}
      </span>
      {step.result && <span className={`shrink-0 ${step.status === 'failed' ? 'text-warning' : 'text-ink-3'}`}>· {step.result}</span>}
    </div>
  );
}

function Mark({ running }: { running: boolean }) {
  return <DocentMark className={`h-4 w-4 shrink-0 ${running ? 'text-accent motion-safe:animate-pulse' : 'text-ink-3'}`} />;
}

/**
 * The model's reasoning. Its last few lines show while it thinks: a local model can spend minutes here,
 * and with the words hidden that looked exactly like a hang. Click for all of it, during or after.
 */
function Reasoning({ step, live }: { step: TurnStep; live: boolean }) {
  const [open, setOpen] = useState(false);
  const running = step.status === 'running';
  const indent = live ? 'pl-6' : '';
  return (
    <div className="min-w-0 text-[12px]">
      <button type="button" onClick={() => setOpen(v => !v)} aria-expanded={open} className="flex items-center gap-2 text-ink-2 transition-colors hover:text-ink">
        {live && <Mark running={running} />}
        <span className={running ? 'text-ink' : ''}>{step.label}</span>
        <ChevronRight className={`h-3 w-3 text-ink-3 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
      </button>
      {open ? (
        <div className={`custom-scrollbar mt-1 max-h-72 overflow-y-auto whitespace-pre-wrap leading-relaxed text-ink-3 ${indent}`}>{step.text}</div>
      ) : running && (
        <div aria-hidden="true" className={`mt-0.5 flex max-h-[3.4rem] flex-col justify-end overflow-hidden ${indent}`}>
          <div className="whitespace-pre-wrap leading-relaxed text-ink-3">{(step.text ?? '').slice(-400)}</div>
        </div>
      )}
    </div>
  );
}
