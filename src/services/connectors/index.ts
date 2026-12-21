// Connector facade. The UI and agents call getCalendar()/getTasks()/getNotes() and get whichever
// backend the user has selected in settings (defaults to 'local'). Native (eventkit/applescript)
// and cloud (google) backends are registered as their phases land; until then we fall back to local
// so behavior is unchanged.

import { useSettingsStore } from '../../store/useSettingsStore';
import { localCalendar, localTasks, localNotes } from './backends/local';
import { eventkitCalendar, eventkitTasks } from './backends/eventkit';
import { applescriptNotes } from './backends/applescript';
import type { BackendId, CalendarConnector, NewCalEvent, NotesConnector, TasksConnector } from './types';

export * from './types';

function backendOf(domain: 'calendar' | 'tasks' | 'notes'): BackendId {
  const integrations = useSettingsStore.getState().integrations as any;
  return (integrations?.[domain]?.backend as BackendId) ?? 'local';
}

export function getCalendar(): CalendarConnector {
  return calendarFor(backendOf('calendar'));
}

/** A specific calendar backend, whatever the setting says now (to update events saved earlier). */
export function calendarFor(backend: BackendId): CalendarConnector {
  switch (backend) {
    case 'eventkit': return eventkitCalendar;
    // case 'google':   return googleCalendar;     // Phase B (reuse existing gcal code)
    default:
      return localCalendar;
  }
}

/** Add several one-time events. Returns their ids in the same order. */
export async function addEvents(calendar: CalendarConnector, events: NewCalEvent[]): Promise<string[]> {
  if (calendar.createEvents) return calendar.createEvents(events);
  const ids: string[] = [];
  try {
    for (const e of events) ids.push(await calendar.createEvent(e));
  } catch (err) {
    // All or nothing: a half-added season is worse than none, and nobody would know which half.
    await removeEvents(calendar, ids).catch(() => {});
    throw err;
  }
  return ids;
}

/** Remove several events. */
export async function removeEvents(calendar: CalendarConnector, ids: string[]): Promise<void> {
  if (calendar.deleteEvents) return calendar.deleteEvents(ids);
  for (const id of ids) await calendar.deleteEvent(id);
}

export function getTasks(): TasksConnector {
  switch (backendOf('tasks')) {
    case 'eventkit': return eventkitTasks;
    default:
      return localTasks;
  }
}

export function getNotes(): NotesConnector {
  switch (backendOf('notes')) {
    case 'applescript': return applescriptNotes;
    default:
      return localNotes;
  }
}
