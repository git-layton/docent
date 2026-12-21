// ─── Shared date utilities ────────────────────────────────────────────────────
// Extracted from PlannerPanel + CalendarPanel — both previously duplicated these.
// Import from here; do not re-implement in individual panels.

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
export const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Local (timezone-safe) ISO date string 'YYYY-MM-DD' for a Date object. */
export function toLocalISODate(dateObj: Date): string {
  const offset = dateObj.getTimezoneOffset() * 60000;
  return new Date(dateObj.getTime() - offset).toISOString().split('T')[0];
}

/** Add `n` days to an ISO date string, returning a new ISO date string. */
export function addISODays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return toLocalISODate(new Date(y, m - 1, d + n));
}

/** Today's ISO date string. */
export function todayISO(): string {
  return toLocalISODate(new Date());
}

/** Format a Unix-ms timestamp as a short human time: '2:30 PM'. */
export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** Format a Unix-ms timestamp as 'Jul 19'. */
export function formatShortDate(ms: number): string {
  const d = new Date(ms);
  return `${MONTH_NAMES[d.getMonth()]} ${d.getDate()}`;
}

/** True for a bare 'YYYY-MM-DD' (an all-day date), false for a datetime. */
export function isDateOnly(iso: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso);
}

/**
 * The LOCAL day an ISO date or datetime falls on. Never slice a datetime instead: stored times are
 * UTC, so a 10 PM Eastern game on Dec 21 reads '2026-12-22T03:00:00Z' and slicing files it a day late.
 */
export function localDayOf(iso: string): string {
  if (isDateOnly(iso)) return iso;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : toLocalISODate(d);
}

/** ISO → epoch ms. A bare date anchors to local midnight, not UTC midnight. */
export function eventMs(iso: string): number {
  if (!isDateOnly(iso)) return Date.parse(iso);
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}

type EventTimes = { start: string; end?: string; allDay: boolean };

/**
 * Every local day an event should appear on. All-day events cover start through end inclusive. A
 * timed event stays on the day it starts, even past midnight, unless it runs a full day or more.
 */
export function eventDays(ev: EventTimes): string[] {
  const first = localDayOf(ev.start);
  if (!ev.end) return [first];
  const startMs = eventMs(ev.start);
  const endMs = eventMs(ev.end);
  if (!(endMs > startMs)) return [first];
  if (!ev.allDay && endMs - startMs < 24 * 60 * 60_000) return [first];
  // A timed end at exactly midnight belongs to the day before.
  const last = ev.allDay ? localDayOf(ev.end) : toLocalISODate(new Date(endMs - 1));
  const days: string[] = [];
  for (let day = first; day <= last && days.length < 366; day = addISODays(day, 1)) days.push(day);
  return days;
}

/** '10:00 PM', or 'All day'. */
export function eventTimeLabel(ev: EventTimes): string {
  return ev.allDay ? 'All day' : formatTime(eventMs(ev.start));
}

/** 'Mon, Dec 21, 10:00 PM', or 'Mon, Dec 21' for an all-day event. */
export function eventWhenLabel(ev: EventTimes): string {
  const d = new Date(eventMs(ev.start));
  const day = `${WEEKDAYS[d.getDay()]}, ${MONTH_NAMES[d.getMonth()]} ${d.getDate()}`;
  return ev.allDay ? day : `${day}, ${formatTime(d.getTime())}`;
}

export interface CalEventSlice { title: string; startMs: number; endMs: number; allDay: boolean }

/**
 * Given a list of calendar events, compute total free minutes within the working day window.
 */
export function computeFreeMinutes(
  events: CalEventSlice[],
  dayStartMs: number,
  dayEndMs: number,
): number {
  const timed = events
    .filter(e => !e.allDay && e.endMs > dayStartMs && e.startMs < dayEndMs)
    .sort((a, b) => a.startMs - b.startMs);
  let freeMs = 0;
  let cursor = dayStartMs;
  for (const ev of timed) {
    const start = Math.max(ev.startMs, dayStartMs);
    const end = Math.min(ev.endMs, dayEndMs);
    if (start > cursor) freeMs += start - cursor;
    cursor = Math.max(cursor, end);
  }
  if (cursor < dayEndMs) freeMs += dayEndMs - cursor;
  return Math.floor(freeMs / 60_000);
}

/** Format a minute count as "2h 30m" or "45m". */
export function formatDuration(minutes: number): string {
  if (minutes <= 0) return '0m';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

/** PURE capacity hint — how many tasks fit in free time. */
export function capacityHint(freeMinutes: number, openTaskCount: number, avgTaskMins = 30): string {
  if (openTaskCount === 0) return 'No open tasks — enjoy your day!';
  const fits = Math.floor(freeMinutes / avgTaskMins);
  const freeStr = formatDuration(freeMinutes);
  if (freeMinutes <= 0) return `${openTaskCount} task${openTaskCount !== 1 ? 's' : ''} queued · No free time found`;
  if (fits === 0) return `${freeStr} free · ${openTaskCount} task${openTaskCount !== 1 ? 's' : ''} queued — too short for a full task`;
  if (fits >= openTaskCount) return `${freeStr} free · All ${openTaskCount} task${openTaskCount !== 1 ? 's' : ''} fit today`;
  return `${freeStr} free · ${fits} of ${openTaskCount} tasks fit today`;
}
