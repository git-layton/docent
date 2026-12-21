// Team schedules from ESPN's public scoreboard feed (no key, no account).
//
// The model never supplies a date. It names a team; this module finds the team and parses the games.
// A model asked for "the next Pacers game" will happily invent one, which is how a made-up Dec 22
// game once got announced. The feed is public but unofficial, so every reader here treats a missing
// field as "unknown" and a bad response as an error, never as "no games".
//
// Privacy: the only thing sent is the league and team in the URL.

import { eventMs, eventWhenLabel, toLocalISODate } from '../../lib/dates';
import type { NewCalEvent } from '../connectors/types';

const BASE = 'https://site.api.espn.com/apis/site/v2/sports';

export interface League {
  /** Path in the feed: '{sport}/{league}'. */
  path: string;
  name: string;
  /** Typical length. The feed doesn't say, so calendar entries use this. */
  hours: number;
  aliases: string[];
  /** Hundreds of teams with overlapping names, so only searched when nothing else matches. */
  college?: boolean;
}

export const LEAGUES: League[] = [
  { path: 'basketball/nba', name: 'NBA', hours: 2.5, aliases: ['nba'] },
  { path: 'football/nfl', name: 'NFL', hours: 3.25, aliases: ['nfl'] },
  { path: 'baseball/mlb', name: 'MLB', hours: 3, aliases: ['mlb'] },
  { path: 'hockey/nhl', name: 'NHL', hours: 2.5, aliases: ['nhl'] },
  { path: 'basketball/wnba', name: 'WNBA', hours: 2, aliases: ['wnba'] },
  { path: 'soccer/usa.1', name: 'MLS', hours: 2, aliases: ['mls', 'major league soccer'] },
  { path: 'soccer/eng.1', name: 'Premier League', hours: 2, aliases: ['premier league', 'epl', 'english premier league'] },
  { path: 'football/college-football', name: 'College football', hours: 3.5, aliases: ['college football', 'ncaa football', 'ncaaf', 'cfb'], college: true },
  { path: 'basketball/mens-college-basketball', name: "Men's college basketball", hours: 2.25, aliases: ['college basketball', "men's college basketball", 'mens college basketball', 'ncaa basketball', 'ncaab', 'ncaam', 'cbb'], college: true },
  { path: 'basketball/womens-college-basketball', name: "Women's college basketball", hours: 2.25, aliases: ["women's college basketball", 'womens college basketball', 'ncaaw'], college: true },
];

export interface TeamRef {
  /** League path, e.g. 'basketball/nba'. */
  league: string;
  id: string;
  name: string;
}

export interface ScheduledGame {
  id: string;
  title: string;
  /** ISO datetime, or a plain date while the league hasn't set a time. */
  start: string;
  allDay: boolean;
  venue?: string;
  /** National channels plus this team's own. The other side's local channels are left out. */
  channels: string[];
  /** 'off' = canceled, or postponed with no new date yet. */
  status: 'scheduled' | 'live' | 'final' | 'off';
}

export interface TeamSchedule {
  team: TeamRef;
  games: ScheduledGame[];
}

/** What a lookup needs, so tests can hand in a saved feed. */
export type GetJson = (url: string, signal?: AbortSignal) => Promise<any>;

const TIMEOUT_MS = 20_000;

/** GET through Tauri's HTTP plugin (the webview itself may not be allowed to), with a deadline. */
const getJson: GetJson = async (url, signal) => {
  let fetcher: typeof fetch = window.fetch.bind(window);
  if ((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__) {
    fetcher = (await import('@tauri-apps/plugin-http')).fetch as typeof fetch;
  }
  const ctrl = new AbortController();
  const deadline = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const relay = () => ctrl.abort();
  signal?.addEventListener('abort', relay, { once: true });
  try {
    const res = await fetcher(url, { method: 'GET', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e: any) {
    if (signal?.aborted) throw e;
    throw new Error(`The schedule site didn't answer (${ctrl.signal.aborted ? 'timed out' : e?.message ?? e}).`);
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', relay);
  }
};

export function leagueByPath(path: string): League | undefined {
  return LEAGUES.find(l => l.path === path);
}

const words = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9' ]+/g, ' ').split(' ').filter(Boolean);

/** Pull a league out of free text ("NBA", "Pacers nba schedule"). */
function leagueIn(text: string): League | undefined {
  const hay = ` ${words(text).join(' ')} `;
  // Longest alias first, so 'college football' isn't read as some shorter name inside it.
  const all = LEAGUES.flatMap(l => l.aliases.map(alias => ({ l, alias }))).sort((a, b) => b.alias.length - a.alias.length);
  return all.find(({ alias }) => hay.includes(` ${words(alias).join(' ')} `))?.l;
}

/** Words people add around a team name that aren't part of it. */
const FILLER = new Set(['the', 'all', 'games', 'game', 'schedule', 'team', 'season', 'my', 'upcoming', 'next']);

interface FeedTeam { ref: TeamRef; exact: Set<string>; tokens: Set<string> }

const teamLists = new Map<string, Promise<FeedTeam[]>>();

function loadTeams(league: League, get: GetJson, signal?: AbortSignal): Promise<FeedTeam[]> {
  const load = async () => {
    const data = await get(`${BASE}/${league.path}/teams?limit=1000`, signal);
    const teams: any[] = data?.sports?.[0]?.leagues?.[0]?.teams ?? [];
    return teams.map(({ team: t }): FeedTeam => {
      const names = [t.displayName, t.shortDisplayName, t.nickname, t.name, t.location, t.abbreviation].filter(Boolean) as string[];
      return {
        ref: { league: league.path, id: String(t.id), name: String(t.displayName ?? t.name) },
        exact: new Set(names.map(n => words(n).join(' '))),
        tokens: new Set(names.flatMap(words)),
      };
    });
  };
  if (get !== getJson) return load(); // tests: no caching across fixtures
  const cached = teamLists.get(league.path);
  if (cached) return cached;
  const p = load();
  teamLists.set(league.path, p);
  p.catch(() => teamLists.delete(league.path));
  return p;
}

/**
 * Teams matching what the person said, best kind of match only. One result means it's settled;
 * several means the name is shared ("Giants", "Cardinals") and the person has to pick.
 */
export async function findTeams(query: string, leagueHint?: string, signal?: AbortSignal, get: GetJson = getJson): Promise<TeamRef[]> {
  const league = (leagueHint && leagueIn(leagueHint)) || leagueIn(query);
  const leagueWords = new Set(league ? league.aliases.flatMap(words) : []);
  const asked = words(query).filter(w => !FILLER.has(w));
  // Drop league words ("pacers nba"), unless they are all that was said.
  const name = asked.filter(w => !leagueWords.has(w));
  const q = name.length ? name : asked;
  if (!q.length) return [];

  const search = async (leagues: League[]): Promise<TeamRef[]> => {
    const results = await Promise.allSettled(leagues.map(l => loadTeams(l, get, signal)));
    const failed = results.find(r => r.status === 'rejected') as PromiseRejectedResult | undefined;
    const teams = results.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
    const exact = teams.filter(t => t.exact.has(q.join(' ')));
    const hits = exact.length ? exact : teams.filter(t => q.every(w => t.tokens.has(w)));
    // Finding nothing while a league failed to load is not the same as "no such team".
    if (!hits.length && failed) throw failed.reason;
    return hits.map(t => t.ref);
  };

  if (league) return search([league]);
  const pro = await search(LEAGUES.filter(l => !l.college));
  return pro.length ? pro : search(LEAGUES.filter(l => l.college));
}

const STATUS_OFF = /CANCEL|POSTPON|FORFEIT|ABANDON/;

/** One feed event → a game, or null when it lacks the basics. */
export function parseGame(ev: any, teamId: string): ScheduledGame | null {
  const comp = ev?.competitions?.[0];
  const when = String(ev?.date ?? comp?.date ?? '');
  const ms = Date.parse(when);
  if (!ev?.id || Number.isNaN(ms)) return null;

  const sides: any[] = comp?.competitors ?? [];
  const teamName = (side: string) => {
    const t = sides.find(c => c.homeAway === side)?.team;
    return t?.shortDisplayName ?? t?.displayName;
  };
  const home = teamName('home');
  const away = teamName('away');
  const title = home && away ? `${away} ${comp?.neutralSite ? 'vs' : 'at'} ${home}` : String(ev.name ?? 'Game');

  const timeSet = (ev.timeValid ?? comp?.timeValid) !== false;
  // With no time set, the feed uses a placeholder hour on the right day in US Eastern time.
  const start = timeSet
    ? new Date(ms).toISOString()
    : new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);

  const ownSide = sides.find(c => String(c.id ?? c.team?.id) === teamId)?.homeAway;
  const channels = ((comp?.broadcasts ?? []) as any[])
    .filter(b => {
      const market = String(b?.market?.type ?? '').toLowerCase();
      return (market === 'national' || market === ownSide) && b?.type?.shortName !== 'Subscription Package';
    })
    .map(b => b?.media?.shortName)
    .filter(Boolean) as string[];

  const type = comp?.status?.type ?? {};
  const name = String(type.name ?? '');
  const status = STATUS_OFF.test(name) ? 'off'
    : type.completed || type.state === 'post' ? 'final'
    : type.state === 'in' || name === 'STATUS_IN_PROGRESS' ? 'live'
    : 'scheduled';

  return {
    id: String(ev.id), title, start, allDay: !timeSet, status,
    ...(comp?.venue?.fullName && { venue: String(comp.venue.fullName) }),
    channels: [...new Set(channels)],
  };
}

const RECENT_MS = 10 * 60_000;
const recentSchedules = new Map<string, { at: number; schedule: TeamSchedule }>();

/**
 * A team's whole schedule, playoffs included. Throws if any part fails to load: a half-loaded
 * schedule looks exactly like a season with games removed, and the sync must never act on that.
 */
export async function getSchedule(team: TeamRef, opts: { signal?: AbortSignal; fresh?: boolean; get?: GetJson } = {}): Promise<TeamSchedule> {
  const { signal, fresh, get = getJson } = opts;
  const key = teamKey(team);
  const recent = recentSchedules.get(key);
  if (!fresh && get === getJson && recent && Date.now() - recent.at < RECENT_MS) return recent.schedule;

  const url = `${BASE}/${team.league}/teams/${encodeURIComponent(team.id)}/schedule`;
  // Soccer lists played and upcoming matches separately; everything else splits by regular season
  // and playoffs, and the playoff list is simply empty until there are games in it.
  const parts = team.league.startsWith('soccer/') ? ['', '?fixture=true'] : ['?seasontype=2', '?seasontype=3'];
  const pages = await Promise.all(parts.map(q => get(url + q, signal)));
  if (!pages.every(p => Array.isArray(p?.events))) throw new Error("The schedule site sent something I couldn't read.");

  const games = new Map<string, ScheduledGame>();
  for (const ev of pages.flatMap(p => p.events)) {
    const game = parseGame(ev, team.id);
    if (game) games.set(game.id, game);
  }
  const schedule = { team, games: [...games.values()].sort((a, b) => eventMs(a.start) - eventMs(b.start)) };
  if (get === getJson) recentSchedules.set(key, { at: Date.now(), schedule });
  return schedule;
}

export function teamKey(team: TeamRef): string {
  return `${team.league}/${team.id}`;
}

/** Still to be played: not finished, not called off, and starting later than now. */
export function upcomingGames(games: ScheduledGame[], now = Date.now()): ScheduledGame[] {
  const today = toLocalISODate(new Date(now));
  return games.filter(g => g.status === 'scheduled' && (g.allDay ? g.start >= today : eventMs(g.start) > now));
}

/** 'DAZN IND, NBCSN', or a plain note that nothing is listed. */
export function channelLabel(game: Pick<ScheduledGame, 'channels'>): string {
  return game.channels.length ? game.channels.join(', ') : 'No channel listed yet';
}

/** A game as a calendar entry. */
export function gameToEvent(game: ScheduledGame, league: string): NewCalEvent {
  const hours = leagueByPath(league)?.hours ?? 2.5;
  return {
    title: game.title,
    start: game.start,
    end: game.allDay ? game.start : new Date(eventMs(game.start) + hours * 60 * 60_000).toISOString(),
    allDay: game.allDay,
    ...(game.venue && { location: game.venue }),
    notes: gameNotes(game),
    recurrence: 'none',
  };
}

export function gameNotes(game: Pick<ScheduledGame, 'channels' | 'allDay'>): string {
  return `${game.allDay ? 'Time not set yet.\n' : ''}Channels: ${channelLabel(game)}`;
}

/** The schedule as short text for the model: real dates it can repeat, never compute. */
export function describeSchedule(schedule: TeamSchedule, now = Date.now(), limit = 10): string {
  const next = upcomingGames(schedule.games, now);
  const league = leagueByPath(schedule.team.league)?.name ?? '';
  if (!next.length) return `${schedule.team.name} (${league}): no upcoming games listed.`;
  const lines = next.slice(0, limit).map(g => `- ${eventWhenLabel(g)}${g.allDay ? ' (time not set)' : ''}: ${g.title}. ${channelLabel(g)}`);
  return [
    `${schedule.team.name} (${league}): ${next.length} upcoming game${next.length === 1 ? '' : 's'}. Times are in the user's own time zone.`,
    ...lines,
    ...(next.length > limit ? [`…and ${next.length - limit} more.`] : []),
  ].join('\n');
}
