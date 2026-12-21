// Local → native migration. Copies the local events (yearly birthdays and the like, plus upcoming
// one-time events) into the user's real macOS calendar. Games from a followed schedule are left out:
// the schedule sync moves those itself, and copying them here too would add every game twice. Non-destructive: the local store is left
// intact (it remains the 'local' backend). Guarded/one-time at the call site via the migrated flag.

import { useTaskStore } from '../../store/useTaskStore';
import type { CalendarEvent } from '../../store/useTaskStore';
import { useScheduleStore } from '../../store/useScheduleStore';
import { eventMs } from '../../lib/dates';
import { eventkitCalendar, eventkitTasks } from './backends/eventkit';
import { recurringEventToNativeEvent, taskToNativeReminder } from './mappers';

function upcomingOneTimeEvents(): CalendarEvent[] {
  const fromFollows = useScheduleStore.getState().followedEventIds();
  return useTaskStore.getState().calendarEvents
    .filter(ev => !fromFollows.has(ev.id) && eventMs(ev.end) >= Date.now());
}

/** Copy local events into the native macOS calendar. Returns how many were created. */
export async function migrateLocalCalendarToEventkit(): Promise<number> {
  const year = new Date().getFullYear();
  let created = 0;
  for (const ev of useTaskStore.getState().recurringEvents) {
    await eventkitCalendar.createEvent(recurringEventToNativeEvent(ev, year));
    created++;
  }
  for (const { id: _id, ...ev } of upcomingOneTimeEvents()) {
    await eventkitCalendar.createEvent({ ...ev, recurrence: 'none' });
    created++;
  }
  return created;
}

/** How many local events are available to migrate (for the confirm/preview). */
export function localCalendarMigrationCount(): number {
  return useTaskStore.getState().recurringEvents.length + upcomingOneTimeEvents().length;
}

/** Copy open local tasks into the native Reminders app. Returns how many were created. */
export async function migrateLocalTasksToEventkit(): Promise<number> {
  const tasks = useTaskStore.getState().tasks.filter((t: any) => !t.completed);
  let created = 0;
  for (const t of tasks) {
    await eventkitTasks.createTask(taskToNativeReminder(t));
    created++;
  }
  return created;
}

/** How many open local tasks are available to migrate (for the confirm/preview). */
export function localTasksMigrationCount(): number {
  return useTaskStore.getState().tasks.filter((t: any) => !t.completed).length;
}
