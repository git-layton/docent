// Puts a team's schedule on the calendar and keeps it current.
//
// planSync is pure: feed + what we saved + what's still on the calendar → what to change. The rules:
//   • Only events this module created are ever touched.
//   • Games already played are left alone.
//   • A game the user deleted stays deleted.
//   • The user's own edits survive: an event changes only when the FEED changed, and only that field.
//   • Nothing is removed because a feed failed, came back empty, or briefly lost a game.
//
// The user's tap on Add is the approval, for that team only.

import { addEvents, calendarFor, getCalendar, removeEvents } from '../connectors';
import type { CalendarConnector, NewCalEvent } from '../connectors/types';
import { useReceiptStore } from '../receipts';
import { useScheduleStore, type FollowedSchedule, type TrackedGame } from '../../store/useScheduleStore';
import { eventMs, localDayOf, toLocalISODate } from '../../lib/dates';
import {
  gameNotes, gameToEvent, getSchedule, teamKey, upcomingGames,
  type ScheduledGame, type TeamSchedule,
} from './espn';

const HOUR = 60 * 60_000;
/** A game has to be gone from the feed this long, across checks, before we believe it. */
const MISSING_GRACE_MS = 20 * HOUR;
const CHECK_EVERY_MS = 20 * HOUR;
const RETRY_AFTER_MS = HOUR;

export interface SyncPlan {
  add: ScheduledGame[];
  update: { gameId: string; eventId: string; patch: Partial<NewCalEvent>; game: ScheduledGame }[];
  /** Called off, or gone from the feed long enough to believe it. */
  cancel: { gameId: string; eventId: string }[];
  /** Deleted from the calendar by the user. */
  userRemoved: string[];
  /** Newly absent from the feed: note the time, change nothing yet. */
  missing: string[];
  /** Were absent, are back. */
  found: string[];
}

const isUpcoming = (g: Pick<TrackedGame, 'start' | 'allDay'>, now: number) =>
  g.allDay ? g.start >= toLocalISODate(new Date(now)) : eventMs(g.start) > now;

export function planSync(
  tracked: Record<string, TrackedGame>,
  feed: ScheduledGame[],
  onCalendar: Set<string>,
  now: number,
): SyncPlan {
  const plan: SyncPlan = { add: [], update: [], cancel: [], userRemoved: [], missing: [], found: [] };
  if (!feed.length) return plan;
  const byId = new Map(feed.map(g => [g.id, g]));
  const upcoming = new Set(upcomingGames(feed, now).map(g => g.id));

  for (const [gameId, t] of Object.entries(tracked)) {
    if (t.state === 'removed') continue;
    const game = byId.get(gameId);
    const live = isUpcoming(t, now);

    if (t.state === 'on' && t.eventId && live && !onCalendar.has(t.eventId)) {
      plan.userRemoved.push(gameId);
      continue;
    }
    if (!game) {
      if (t.state !== 'on' || !live) continue;
      if (!t.missingSince) plan.missing.push(gameId);
      else if (now - t.missingSince >= MISSING_GRACE_MS) plan.cancel.push({ gameId, eventId: t.eventId! });
      continue;
    }
    if (t.missingSince) plan.found.push(gameId);
    if (t.state === 'off') {
      if (upcoming.has(gameId)) plan.add.push(game);
      continue;
    }
    if (game.status === 'off') {
      if (live) plan.cancel.push({ gameId, eventId: t.eventId! });
      continue;
    }
    // Played or under way: whatever is on the calendar is history now.
    if (!upcoming.has(gameId)) continue;

    const patch: Partial<NewCalEvent> = {};
    if (game.start !== t.start || game.allDay !== t.allDay) Object.assign(patch, { start: game.start, allDay: game.allDay });
    if (game.title !== t.title) patch.title = game.title;
    if ((game.venue ?? '') !== (t.venue ?? '')) patch.location = game.venue ?? '';
    if (gameNotes(game) !== t.notes) patch.notes = gameNotes(game);
    if (Object.keys(patch).length) plan.update.push({ gameId, eventId: t.eventId!, patch, game });
  }

  for (const game of feed) {
    if (upcoming.has(game.id) && !(game.id in tracked)) plan.add.push(game);
  }
  return plan;
}

const track = (game: ScheduledGame, eventId: string): TrackedGame => ({
  state: 'on', eventId, title: game.title, start: game.start, allDay: game.allDay,
  ...(game.venue && { venue: game.venue }), notes: gameNotes(game),
});

/** Ids of our events still on the calendar, from today through the last tracked game. */
async function stillOnCalendar(calendar: CalendarConnector, follow: FollowedSchedule, now: number): Promise<Set<string>> {
  const days = Object.values(follow.games).filter(g => g.state === 'on').map(g => localDayOf(g.start));
  const today = toLocalISODate(new Date(now));
  const last = days.reduce((a, b) => (b > a ? b : a), today);
  // An event the user moved can sit outside the tracked range, so look well past both ends.
  const pad = (iso: string, months: number) => { const d = new Date(eventMs(iso)); d.setMonth(d.getMonth() + months); return toLocalISODate(d); };
  return new Set((await calendar.listEvents(pad(today, -1), pad(last, 6))).map(e => e.id));
}

export interface SyncResult { added: number; moved: number; updated: number; canceled: number }

const changed = (r: SyncResult) => r.added + r.moved + r.updated + r.canceled > 0;

/** 'Added 2 games, 1 moved' */
export function describeSync(r: SyncResult): string {
  const n = (count: number, word: string) => `${count} ${word}`;
  return [
    r.added && n(r.added, r.added === 1 ? 'game added' : 'games added'),
    r.moved && n(r.moved, 'rescheduled'),
    r.canceled && n(r.canceled, 'called off'),
    r.updated && n(r.updated, 'with new details'),
  ].filter(Boolean).join(', ') || 'No changes';
}

// One change at a time, so a background check can't bring back a team that was just removed.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
}

const NOTHING: SyncResult = { added: 0, moved: 0, updated: 0, canceled: 0 };

/**
 * Write one follow's changes. The calendar is written first, then what we remember about it.
 * `restore` is for the Add button: games the user had deleted come back, because they asked.
 */
async function applySchedule(follow: FollowedSchedule, schedule: TeamSchedule, now: number, restore = false): Promise<SyncResult> {
  const active = getCalendar();
  const previous = calendarFor(follow.backend);
  const games = { ...follow.games };
  const onCalendar = await stillOnCalendar(previous, follow, now);
  let plan = planSync(games, schedule.games, onCalendar, now);

  if (restore) {
    for (const [id, g] of Object.entries(games)) if (g.state === 'removed' || plan.userRemoved.includes(id)) delete games[id];
    plan = planSync(games, schedule.games, onCalendar, now);
  }
  const mine = Object.values(games).filter(g => g.state === 'on' && isUpcoming(g, now)).length;
  if (mine >= 2 && plan.userRemoved.length === mine) {
    // Every game is gone. That's someone clearing them out (or a calendar we can't see), not
    // dozens of separate choices, so stop instead of adding the next one that turns up.
    await useScheduleStore.getState().patch(follow.id, {
      keepUpdated: false, checkedAt: now, problem: "These games aren't on your calendar anymore, so I stopped updating them.",
    });
    return NOTHING;
  }

  for (const id of plan.userRemoved) games[id] = { ...games[id], state: 'removed', eventId: undefined };
  for (const id of plan.missing) games[id] = { ...games[id], missingSince: now };
  for (const id of plan.found) games[id] = { ...games[id], missingSince: undefined };

  // The user switched calendars: carry the upcoming games over to the new one.
  let leftBehind: string[] = [];
  if (active.backend !== follow.backend) {
    const moving = Object.entries(games).filter(([, g]) => g.state === 'on' && isUpcoming(g, now));
    leftBehind = moving.map(([, g]) => g.eventId!);
    for (const [id] of moving) delete games[id];
    plan = planSync(games, schedule.games, new Set(), now);
  }

  const { league } = schedule.team;
  const ids = plan.add.length ? await addEvents(active, plan.add.map(g => gameToEvent(g, league))) : [];
  plan.add.forEach((g, i) => { games[g.id] = track(g, ids[i]); });
  // Even if something below fails partway, remember what was written, or the next check would add
  // those games a second time.
  const remember = async (finished: boolean) => {
    try {
      await useScheduleStore.getState().save({
        ...follow, games, backend: active.backend, problem: undefined, checkedAt: finished ? now : follow.checkedAt,
      });
    } catch (e) {
      await removeEvents(active, ids).catch(() => {});
      throw e;
    }
  };
  try {
    for (const u of plan.update) {
      await active.updateEvent(u.eventId, u.patch.start ? { ...u.patch, end: gameToEvent(u.game, league).end } : u.patch);
      games[u.gameId] = track(u.game, u.eventId);
    }
    if (plan.cancel.length) {
      await removeEvents(active, plan.cancel.map(c => c.eventId));
      for (const c of plan.cancel) games[c.gameId] = { ...games[c.gameId], state: 'off', eventId: undefined, missingSince: undefined };
    }
  } catch (e) {
    await remember(false);
    throw e;
  }
  await remember(true);
  if (leftBehind.length) await removeEvents(previous, leftBehind).catch(() => {});

  const moved = plan.update.filter(u => u.patch.start).length;
  return {
    added: Math.max(0, plan.add.length - leftBehind.length),
    moved, updated: plan.update.length - moved, canceled: plan.cancel.length,
  };
}

/**
 * The Add button. Puts every upcoming game on the calendar and remembers which events are ours.
 * For a team that's already followed it only fills in what's missing. The first add can be undone
 * in one go from its receipt.
 */
export function addSchedule(schedule: TeamSchedule, keepUpdated: boolean, now = Date.now()): Promise<{ added: number; receiptId?: string }> {
  return inTurn(async () => {
    const id = teamKey(schedule.team);
    await useScheduleStore.getState().hydrate();
    const existing = useScheduleStore.getState().follows.find(f => f.id === id);
    const follow: FollowedSchedule = existing
      ? { ...existing, keepUpdated }
      : { id, team: schedule.team, backend: getCalendar().backend, keepUpdated, games: {}, addedAt: now, checkedAt: now };
    const { added } = await applySchedule(follow, schedule, now, true);
    if (!added) return { added };
    const what = `${added} ${schedule.team.name} game${added === 1 ? '' : 's'}`;
    const receipt = useReceiptStore.getState().record({
      surface: 'calendar',
      action: `Added ${what}`,
      summary: `Added ${what} to your calendar${keepUpdated ? ', kept up to date from the league schedule' : ''}`,
    }, existing ? undefined : () => removeSchedule(id));
    return { added, receiptId: receipt.id };
  });
}

/** Take a team's games off the calendar and stop following it. Games already played stay. */
export function removeSchedule(id: string, now = Date.now()): Promise<void> {
  return inTurn(async () => {
    await useScheduleStore.getState().hydrate();
    const follow = useScheduleStore.getState().follows.find(f => f.id === id);
    if (!follow) return;
    const upcoming = Object.values(follow.games).filter(g => g.state === 'on' && g.eventId && isUpcoming(g, now));
    await removeEvents(calendarFor(follow.backend), upcoming.map(g => g.eventId!));
    await useScheduleStore.getState().remove(id);
  });
}

/** Check one followed team against the feed now. */
export async function checkSchedule(id: string, now = Date.now(), load = getSchedule): Promise<SyncResult> {
  const store = () => useScheduleStore.getState();
  const team = store().follows.find(f => f.id === id)?.team;
  if (!team) return NOTHING;
  try {
    const schedule = await load(team, { fresh: true });
    if (!schedule.games.length) throw new Error('The schedule came back empty.');
    const result = await inTurn(async () => {
      const follow = store().follows.find(f => f.id === id); // it may have been removed while loading
      return follow ? applySchedule(follow, schedule, now) : NOTHING;
    });
    if (changed(result)) {
      useReceiptStore.getState().record({
        surface: 'calendar',
        action: `Updated the ${team.name} schedule`,
        summary: `${team.name} schedule: ${describeSync(result)}`,
      });
    }
    return result;
  } catch (e) {
    await store().patch(id, { triedAt: now, problem: "Couldn't refresh the schedule. Your games are unchanged." }).catch(() => {});
    throw e;
  }
}

/** Follows due for a check: about once a day, an hour after a failure, and soon after launch. */
export function dueFollows(follows: FollowedSchedule[], now: number, atLaunch = false): FollowedSchedule[] {
  return follows.filter(f => {
    if (!f.keepUpdated) return false;
    const failed = (f.triedAt ?? 0) > f.checkedAt;
    if (failed) return now - f.triedAt! >= RETRY_AFTER_MS;
    return now - f.checkedAt >= (atLaunch ? HOUR : CHECK_EVERY_MS);
  });
}

/** Bring every due schedule up to date. Returns one line per team that changed. */
export async function syncFollowedSchedules(atLaunch = false, now = Date.now()): Promise<string[]> {
  await useScheduleStore.getState().hydrate();
  const lines: string[] = [];
  for (const follow of dueFollows(useScheduleStore.getState().follows, now, atLaunch)) {
    try {
      const result = await checkSchedule(follow.id, now);
      if (changed(result)) lines.push(`${follow.team.name}: ${describeSync(result)}`);
    } catch (e) {
      console.warn(`[schedules] ${follow.team.name} not refreshed:`, e);
    }
  }
  return lines;
}
