/**
 * Three dots: busy, with nothing true to say about what. Used only when there is no real step to name,
 * because inventing a label there would be a lie about what's happening. See MindReadingIndicator.
 */
export const TypingIndicator = ({ inline = false }: { inline?: boolean }) => (
  <div className={`flex items-center gap-1.5 animate-in fade-in zoom-in duration-300 ${inline ? 'py-1 min-h-[24px]' : 'px-4 py-3 bg-panel-2 rounded-2xl w-fit shadow-sm border border-edge'}`}>
    {[0, 200, 400].map(delay => (
      <div key={delay} className="w-1.5 h-1.5 bg-accent rounded-full" style={{ animation: `typingBounce 1.4s infinite ${delay}ms` }} />
    ))}
  </div>
);
