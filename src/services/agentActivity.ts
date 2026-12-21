// How a turn's actions are named and matched to the receipts they leave.

/**
 * Which receipts were appended after `mark`, given the ledger's ids newest-first.
 *
 * `mark` is the id that sat on top before the turn began, so everything ahead of it is new. A null
 * mark means the ledger was empty, so all of it is this turn's. A mark that is no longer present
 * means it aged past the ledger cap mid-turn — vanishingly unlikely at CAP 200, and we deliberately
 * fall back to "claim everything" rather than "claim nothing", since showing a superset of what a
 * turn did is a smaller lie than silently showing none of it.
 */
export function receiptsSince(ledgerIdsNewestFirst: string[], mark: string | null): string[] {
  if (!mark) return [...ledgerIdsNewestFirst];
  const edge = ledgerIdsNewestFirst.indexOf(mark);
  return edge === -1 ? [...ledgerIdsNewestFirst] : ledgerIdsNewestFirst.slice(0, edge);
}

/** Human, present-tense phrasing for an action about to run. Falls back to the raw pair so a new
 *  tool shows *something* readable rather than silently reverting to anonymous dots. */
export function activityLabel(tool: string, op: string): string {
  const map: Record<string, string> = {
    'note:create': 'Writing a note',
    'task:create': 'Adding a task',
    'task:complete': 'Completing a task',
    'calendar:create': 'Creating a calendar event',
    'message:send': 'Sending a message',
    'mail:send': 'Sending mail',
    'memory:save': 'Saving to memory',
    'memory:update': 'Updating memory',
    'playbook:capture': 'Learning a playbook',
    'playbook:execute': 'Running a playbook',
    'browser:open': 'Opening a page',
  };
  return map[`${tool}:${op}`] ?? `${op} ${tool}`.replace(/^\w/, c => c.toUpperCase());
}
