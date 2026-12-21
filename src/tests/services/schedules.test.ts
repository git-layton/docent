// A followed team's schedule, end to end against a trimmed copy of the real feed (Dec 20 2026).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import feed from '../fixtures/espnPacers.json';
import {
  describeSchedule, findTeams, gameToEvent, getSchedule, parseGame, upcomingGames, type ScheduledGame, type TeamSchedule,
} from '../../services/schedules/espn';
import { addSchedule, checkSchedule, describeSync, dueFollows, planSync, removeSchedule } from '../../services/schedules/sync';
import { useScheduleStore, type FollowedSchedule } from '../../store/useScheduleStore';
import { useTaskStore } from '../../store/useTaskStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { __resetReceipts, useReceiptStore } from '../../services/receipts';
import { eventDays, eventWhenLabel } from '../../lib/dates';
import { db } from '../../services/database';

vi.stubEnv('TZ', 'America/Indiana/Indianapolis');

const NOW = Date.parse('2026-12-21T04:00:00Z'); // Sunday Dec 20, 11 PM in Indiana
const DAY = 24 * 60 * 60_000;
const PACERS = { league: 'basketball/nba', id: '11', name: 'Indiana Pacers' };
const PACERS_ID = 'basketball/nba/11';
const LAKERS_GAME = '401910167';

const get = async (url: string) => {
  if (url.includes('/basketball/nba/teams?')) return { sports: [{ leagues: [{ teams: feed.nbaTeams }] }] };
  if (url.includes('/teams?')) return { sports: [{ leagues: [{ teams: [] }] }] };
  if (url.endsWith('seasontype=2')) return feed.pacersRegular;
  if (url.endsWith('seasontype=3')) return { events: [] };
  throw new Error(`unexpected ${url}`);
};

let schedule: TeamSchedule;
const events = () => useTaskStore.getState().calendarEvents;
const follow = () => useScheduleStore.getState().follows[0];
const withGames = (change: (games: ScheduledGame[]) => ScheduledGame[]) => async () => ({ ...schedule, games: change(schedule.games) });
const edit = (id: string, patch: Partial<ScheduledGame>) => withGames(gs => gs.map(g => (g.id === id ? { ...g, ...patch } : g)));

beforeEach(async () => {
  localStorage.clear();
  __resetReceipts();
  useTaskStore.setState({ calendarEvents: [], recurringEvents: [], tasks: [] });
  useScheduleStore.setState({ follows: [] });
  useSettingsStore.setState({ integrations: {} as any });
  schedule = await getSchedule(PACERS, { get });
});

describe('finding the team', () => {
  it.each([['Pacers'], ['Indiana Pacers'], ['the Pacers NBA schedule'], ['IND']])('%s', async query => {
    expect(await findTeams(query, undefined, undefined, get)).toEqual([PACERS]);
  });

  it('returns every match when a name is shared, instead of picking one', async () => {
    const shared = async (url: string) => (/football\/nfl|baseball\/mlb/.test(url)
      ? { sports: [{ leagues: [{ teams: [{ team: { id: '1', displayName: url.includes('nfl') ? 'New York Giants' : 'San Francisco Giants', name: 'Giants' } }] }] }] }
      : { sports: [{ leagues: [{ teams: [] }] }] });
    expect((await findTeams('Giants', undefined, undefined, shared)).map(t => t.name).sort()).toEqual(['New York Giants', 'San Francisco Giants']);
    expect((await findTeams('Giants', 'NFL', undefined, shared)).map(t => t.name)).toEqual(['New York Giants']);
  });

  it('reports a failed lookup as a failure, not as "no such team"', async () => {
    const down = async () => { throw new Error('offline'); };
    await expect(findTeams('Pacers', undefined, undefined, down)).rejects.toThrow('offline');
    expect(await findTeams('Zzyzx', 'nba', undefined, get)).toEqual([]);
  });
});

describe('reading the feed', () => {
  it('finds the 54 games still to come, starting with the Lakers', () => {
    const next = upcomingGames(schedule.games, NOW);
    expect(next).toHaveLength(54);
    expect(next[0]).toMatchObject({ id: LAKERS_GAME, title: 'Pacers at Lakers', venue: 'crypto.com Arena' });
  });

  it('puts the 10 PM Lakers game on Dec 21, not Dec 22', () => {
    const event = gameToEvent(upcomingGames(schedule.games, NOW)[0], PACERS.league);
    expect(event.start.startsWith('2026-12-22T03:00')).toBe(true); // stored in UTC, already the 22nd
    expect(eventDays(event)).toEqual(['2026-12-21']);
    expect(eventWhenLabel(event)).toBe('Mon, Dec 21, 10:00 PM');
  });

  it('has no game on Dec 22, the date Docent once made up', () => {
    expect(schedule.games.filter(g => eventDays({ start: g.start, allDay: g.allDay }).includes('2026-12-22'))).toEqual([]);
  });

  it("lists this team's channels, not the other side's", () => {
    const next = upcomingGames(schedule.games, NOW);
    expect(next[0].channels).toContain('DAZN IND');
    expect(next.flatMap(g => g.channels)).not.toContain('Spectrum Sports Net');
    expect(next.filter(g => g.channels.includes('DAZN IND'))).toHaveLength(36);
  });

  it('files a game with no time yet as all day on its own date', () => {
    const [tbd] = feed.nflTimeNotSet;
    expect(parseGame(tbd, '11')).toMatchObject({ start: '2027-01-10', allDay: true, title: 'Jaguars at Colts' });
  });

  it('fails when only half the schedule loads', async () => {
    const half = async (url: string) => { if (url.endsWith('=3')) throw new Error('HTTP 500'); return get(url); };
    await expect(getSchedule(PACERS, { get: half })).rejects.toThrow('HTTP 500');
    await expect(getSchedule(PACERS, { get: async () => ({ oops: true }) })).rejects.toThrow("couldn't read");
  });

  it('gives the model real dates to repeat', () => {
    const text = describeSchedule(schedule, NOW, 2);
    expect(text).toContain('54 upcoming games');
    expect(text).toContain('Mon, Dec 21, 10:00 PM: Pacers at Lakers.');
    expect(text).toContain('…and 52 more.');
  });
});

describe('adding a schedule', () => {
  it('adds every upcoming game in one save, with one undo for all of them', async () => {
    const save = vi.spyOn(db, 'set');
    const { added, receiptId } = await addSchedule(schedule, true, NOW);
    expect(added).toBe(54);
    expect(events()).toHaveLength(54);
    expect(save.mock.calls.filter(([key]) => key === 'calendarEvents')).toHaveLength(1);
    expect(events()[0]).toMatchObject({ title: 'Pacers at Lakers', allDay: false, notes: 'Channels: NBA TV, DAZN IND' });

    await useReceiptStore.getState().undo(receiptId!);
    expect(events()).toEqual([]);
    expect(useScheduleStore.getState().follows).toEqual([]);
    save.mockRestore();
  });

  it('adds nothing twice', async () => {
    await addSchedule(schedule, true, NOW);
    expect((await addSchedule(schedule, true, NOW)).added).toBe(0);
    expect(describeSync(await checkSchedule(PACERS_ID, NOW + DAY / 4, async () => schedule))).toBe('No changes');
    expect(events()).toHaveLength(54);
  });

  it('says so when the calendar could not be saved, and leaves nothing behind', async () => {
    const save = vi.spyOn(db, 'set').mockResolvedValue(false);
    await expect(addSchedule(schedule, true, NOW)).rejects.toThrow("Couldn't save");
    save.mockRestore();
    expect(events()).toEqual([]);
    expect(useScheduleStore.getState().follows).toEqual([]);
  });

  it('keeps other events when removing the schedule', async () => {
    useTaskStore.setState({ calendarEvents: [{ id: 'mine', title: 'Dentist', start: '2026-12-23', end: '2026-12-23', allDay: true }] });
    await addSchedule(schedule, true, NOW);
    await removeSchedule(PACERS_ID, NOW);
    expect(events().map(e => e.id)).toEqual(['mine']);
  });
});

describe('staying current', () => {
  beforeEach(async () => { await addSchedule(schedule, true, NOW); });
  const eventFor = (gameId: string) => events().find(e => e.id === follow().games[gameId].eventId);
  const later = NOW + DAY / 2;

  it('moves a rescheduled game', async () => {
    const result = await checkSchedule(PACERS_ID, later, edit(LAKERS_GAME, { start: '2026-12-24T01:00:00.000Z' }));
    expect(result).toMatchObject({ added: 0, moved: 1, canceled: 0 });
    expect(eventFor(LAKERS_GAME)).toMatchObject({ start: '2026-12-24T01:00:00.000Z', end: '2026-12-24T03:30:00.000Z' });
  });

  it('adds new games, such as playoffs', async () => {
    const extra: ScheduledGame = { id: 'playoff-1', title: 'Heat at Pacers', start: '2027-04-18T23:00:00.000Z', allDay: false, channels: [], status: 'scheduled' };
    expect((await checkSchedule(PACERS_ID, later, withGames(gs => [...gs, extra]))).added).toBe(1);
    expect(eventFor('playoff-1')).toMatchObject({ title: 'Heat at Pacers', notes: 'Channels: No channel listed yet' });
  });

  it('takes a canceled game off, and puts it back if it is played after all', async () => {
    expect((await checkSchedule(PACERS_ID, later, edit(LAKERS_GAME, { status: 'off' }))).canceled).toBe(1);
    expect(events()).toHaveLength(53);
    expect((await checkSchedule(PACERS_ID, later, async () => schedule)).added).toBe(1);
    expect(events()).toHaveLength(54);
  });

  it('never re-adds a game the user deleted', async () => {
    const { eventId } = follow().games[LAKERS_GAME];
    await useTaskStore.getState().changeCalendarEvents(all => all.filter(e => e.id !== eventId));
    for (const at of [later, later + DAY / 4]) await checkSchedule(PACERS_ID, at, async () => schedule);
    expect(events()).toHaveLength(53);
    expect(follow().games[LAKERS_GAME].state).toBe('removed');
  });

  it("keeps the user's own edits when the feed hasn't changed", async () => {
    const { eventId } = follow().games[LAKERS_GAME];
    await useTaskStore.getState().changeCalendarEvents(all => all.map(e => (e.id === eventId ? { ...e, title: 'Lakers with Sam' } : e)));
    await checkSchedule(PACERS_ID, later, edit(LAKERS_GAME, { channels: ['NBA TV'] }));
    expect(eventFor(LAKERS_GAME)).toMatchObject({ title: 'Lakers with Sam', notes: 'Channels: NBA TV' });
  });

  it.each([
    ['fails', async () => { throw new Error('HTTP 500'); }],
    ['comes back empty', async () => ({ team: PACERS, games: [] })],
  ])('changes nothing when the feed %s', async (_name, load) => {
    await expect(checkSchedule(PACERS_ID, later, load as any)).rejects.toThrow();
    expect(events()).toHaveLength(54);
    expect(follow().problem).toContain('Your games are unchanged');
  });

  it('waits most of a day before believing a game has vanished', async () => {
    const without = withGames(gs => gs.filter(g => g.id !== '401910167' && g.id !== lastId));
    const lastId = upcomingGames(schedule.games, NOW).slice(-1)[0].id;
    expect((await checkSchedule(PACERS_ID, NOW + 1000, without)).canceled).toBe(0);
    expect(events()).toHaveLength(54);
    // Back again: the clock resets.
    await checkSchedule(PACERS_ID, NOW + 2000, async () => schedule);
    expect(follow().games[lastId].missingSince).toBeUndefined();
    await checkSchedule(PACERS_ID, NOW + 3000, without);
    expect((await checkSchedule(PACERS_ID, NOW + 21 * 60 * 60_000, without)).canceled).toBe(2);
  });

  it('leaves games already played alone', async () => {
    const afterLakers = Date.parse('2026-12-22T12:00:00Z');
    await checkSchedule(PACERS_ID, afterLakers, withGames(gs => gs.filter(g => g.id !== LAKERS_GAME)));
    await checkSchedule(PACERS_ID, afterLakers + 2 * DAY, withGames(gs => gs.filter(g => g.id !== LAKERS_GAME)));
    expect(eventFor(LAKERS_GAME)).toBeTruthy();
  });

  it('stops, rather than starting over, when all the games were cleared out', async () => {
    await useTaskStore.getState().changeCalendarEvents(() => []);
    await checkSchedule(PACERS_ID, later, async () => schedule);
    expect(events()).toEqual([]);
    expect(follow()).toMatchObject({ keepUpdated: false });
    // Asking again puts them back.
    expect((await addSchedule(schedule, true, later)).added).toBe(54);
    expect(events()).toHaveLength(54);
  });

  it('does not bring a team back if it was removed during a check', async () => {
    let release!: () => void;
    const slow = () => new Promise<TeamSchedule>(r => { release = () => r(schedule); });
    const check = checkSchedule(PACERS_ID, later, slow);
    await removeSchedule(PACERS_ID, later);
    release();
    await check;
    expect(events()).toEqual([]);
    expect(useScheduleStore.getState().follows).toEqual([]);
  });
});

describe('when to check', () => {
  const f = (patch: Partial<FollowedSchedule>): FollowedSchedule =>
    ({ id: 'x', team: PACERS, backend: 'local', keepUpdated: true, games: {}, addedAt: 0, checkedAt: NOW, ...patch });
  const HOUR = DAY / 24;

  it('checks daily, at launch, and an hour after a failure', () => {
    expect(dueFollows([f({})], NOW + 5 * HOUR)).toHaveLength(0);
    expect(dueFollows([f({})], NOW + 21 * HOUR)).toHaveLength(1);
    expect(dueFollows([f({})], NOW + 5 * HOUR, true)).toHaveLength(1);
    expect(dueFollows([f({ triedAt: NOW + HOUR })], NOW + 1.5 * HOUR)).toHaveLength(0);
    expect(dueFollows([f({ triedAt: NOW + HOUR })], NOW + 2 * HOUR)).toHaveLength(1);
    expect(dueFollows([f({ keepUpdated: false })], NOW + 99 * HOUR, true)).toHaveLength(0);
  });
});

it('planSync does nothing with an empty feed', () => {
  expect(planSync({ a: { state: 'on', eventId: 'e', title: 't', start: '2027-01-01', allDay: true, notes: '' } }, [], new Set(), NOW))
    .toMatchObject({ add: [], cancel: [], userRemoved: [] });
});
