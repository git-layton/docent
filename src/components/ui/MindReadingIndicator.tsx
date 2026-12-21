import type { ReactNode } from 'react';
import { useChatStore } from '../../store/useChatStore';
import { DocentMark } from './DocentMark';

/**
 * Stages are named in App.tsx for whoever has to diagnose a hang from a log ("sending to model").
 * These are the same steps in words for the person waiting. Anything not listed reads as it is.
 */
const PLAIN: Record<string, string> = {
  starting: 'Getting started',
  routing: 'Getting started',
  'searching your knowledge': 'Looking through your notes',
  'evidence check': 'Checking what I found',
  'sending to model': 'Thinking',
  receiving: 'Thinking',
};

/**
 * The "alive" waiting state — Docent shown in the act of reading, not a progress bar.
 *
 * The bare dots (TypingIndicator) say "busy" and nothing else, so a turn spent reading your
 * knowledge looked identical to one that had simply hung. Every turnStage set in App.tsx is a
 * REAL step the turn is on ("searching your knowledge", "evidence check", "sending to model") —
 * never a guess — so here we narrate it, with the glasses mark scanning as if reading. When there is
 * no real stage to name, `fallback` shows instead of an invented label.
 *
 * The narration span is keyed on the stage so each new step fades in instead of snapping — the
 * motion is the point: waiting should feel like a mind at work, not a spinner.
 */
export function MindReadingIndicator({ fallback = null }: { fallback?: ReactNode }) {
  const stage = useChatStore(s => s.turnStage);
  if (!stage) return <>{fallback}</>;
  const words = PLAIN[stage] ?? stage.charAt(0).toUpperCase() + stage.slice(1);
  return (
    <div className="flex items-center gap-2 text-[12px]">
      <DocentMark className="docent-scan h-4 w-4 shrink-0 text-accent" />
      <span key={words} className="text-ink-2 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-left-1 motion-safe:duration-300">
        {words}…
      </span>
      <style>{`@media (prefers-reduced-motion: no-preference){.docent-scan{animation:mindScan 2.6s ease-in-out infinite}}@keyframes mindScan{0%,100%{transform:translateX(-1.5px) rotate(-5deg);opacity:.7}50%{transform:translateX(1.5px) rotate(5deg);opacity:1}}`}</style>
    </div>
  );
}
