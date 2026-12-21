// Pure transforms between the local store shapes (RecurringEvent / Task in useTaskStore) and the
// backend-agnostic connector models. No I/O here — kept pure so it's unit-testable without any
// native APIs (these are exercised by src/tests/services/connectors.test.ts).

import type { CalendarEvent, RecurringEvent } from '../../store/useTaskStore';
import { eventMs, isDateOnly, toLocalISODate } from '../../lib/dates';
import type { CalEvent, NewCalEvent, NewTaskItem, TaskItem } from './types';

const EVENT_EMOJI: Record<RecurringEvent['type'], string> = {
  birthday: '🎂',
  anniversary: '💍',
  custom: '🎉',
};

/** Display title for a recurring event, prefixed with its emoji. */
export function recurringEventTitle(ev: Pick<RecurringEvent, 'type' | 'name'>): string {
  return `${EVENT_EMOJI[ev.type] ?? '🎉'} ${ev.name}`.trim();
}

/** Zero-padded 'YYYY-MM-DD' for a given year + the event's month/day. */
export function recurringEventDate(ev: Pick<RecurringEvent, 'month' | 'day'>, year: number): string {
  const mm = String(ev.month).padStart(2, '0');
  const dd = String(ev.day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

/** One concrete occurrence of a recurring event, as an all-day CalEvent for the given year. */
export function recurringEventOccurrence(ev: RecurringEvent, year: number): CalEvent {
  const date = recurringEventDate(ev, year);
  return {
    id: `local-ev-${ev.id}-${year}`,
    title: recurringEventTitle(ev),
    start: date,
    end: date,
    allDay: true,
    recurrence: 'yearly',
    source: 'local',
  };
}

/**
 * Migration input: a recurring event → a native all-day, yearly-recurring event.
 * Anchored at the event's own `year` if known, otherwise the current year.
 */
export function recurringEventToNativeEvent(ev: RecurringEvent, currentYear: number): NewCalEvent {
  const date = recurringEventDate(ev, ev.year ?? currentYear);
  return {
    title: recurringEventTitle(ev),
    start: date,
    end: date,
    allDay: true,
    recurrence: 'yearly',
  };
}

const HOUR_MS = 60 * 60_000;

/**
 * Settle an event's times before it is stored: all-day events become plain dates, timed events
 * become UTC datetimes, and a missing or backwards end becomes one hour (or the same day).
 * Throws on a start nobody could place on a calendar, rather than saving a guess.
 */
export function normalizeEventTimes(e: { start: string; end?: string; allDay?: boolean }): Pick<CalendarEvent, 'start' | 'end' | 'allDay'> {
  const startMs = eventMs(e.start);
  if (Number.isNaN(startMs)) throw new Error(`“${e.start}” isn't a date I can use.`);
  if (e.allDay ?? isDateOnly(e.start)) {
    const start = e.start.slice(0, 10);
    const end = (e.end ?? '').slice(0, 10);
    return { start, end: isDateOnly(end) && end > start ? end : start, allDay: true };
  }
  const endMs = e.end ? eventMs(e.end) : NaN;
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(endMs > startMs ? endMs : startMs + HOUR_MS).toISOString(),
    allDay: false,
  };
}

/** New times for an event being edited. Moving only the start keeps the event's length. */
export function movedEventTimes(
  ev: Pick<CalendarEvent, 'start' | 'end' | 'allDay'>,
  patch: { start?: string; end?: string; allDay?: boolean },
): Pick<CalendarEvent, 'start' | 'end' | 'allDay'> {
  const start = patch.start ?? ev.start;
  const allDay = patch.allDay ?? isDateOnly(start);
  let end = patch.end;
  if (!end && allDay === ev.allDay) {
    const lengthMs = eventMs(ev.end) - eventMs(ev.start);
    const endMs = eventMs(start) + lengthMs;
    if (!Number.isNaN(endMs)) end = allDay ? toLocalISODate(new Date(endMs)) : new Date(endMs).toISOString();
  }
  return normalizeEventTimes({ start, end, allDay });
}

/** Local one-time event → connector CalEvent. */
export function calendarEventToCalEvent(ev: CalendarEvent): CalEvent {
  return { ...ev, recurrence: 'none', source: 'local' };
}

/** Local store task → connector TaskItem. */
export function taskToTaskItem(t: any): TaskItem {
  return {
    id: t.id,
    title: t.title,
    completed: !!t.completed,
    dueDate: t.dueDate || undefined,
    endDate: t.endDate || undefined,
    details: t.details || undefined,
    location: t.location || undefined,
    source: 'local',
  };
}

/** Migration input: a local task → a native reminder payload. */
export function taskToNativeReminder(t: any): NewTaskItem {
  return {
    title: t.title,
    dueDate: t.dueDate || undefined,
    endDate: t.endDate || undefined,
    details: t.details || undefined,
    location: t.location || undefined,
  };
}

/** Years that the [startISO, endISO] window spans (inclusive), for expanding yearly events. */
export function yearsInRange(startISO: string, endISO: string): number[] {
  if (!/^\d{4}/.test(startISO) || !/^\d{4}/.test(endISO)) return [];
  const sy = Number(startISO.slice(0, 4));
  const ey = Number(endISO.slice(0, 4));
  if (ey < sy) return [];
  const out: number[] = [];
  for (let y = sy; y <= ey; y++) out.push(y);
  return out;
}
