// Read-only actions the model can run mid-turn: they fetch something, hand it back to the model, and
// change nothing. Everything else (creating, sending, deleting) is a write and goes through
// executeAgentAction and its approval rules instead.

import type { AgentAction } from './agentActions';
import { webSearchCapability } from './capabilities/builtins/webSearch';
import type { CapabilityContext, CapabilitySource } from './capabilities/types';
import { describeSchedule, findTeams, getSchedule, leagueByPath, teamKey, upcomingGames, type TeamRef } from './schedules/espn';
import type { ToolRoute } from './memoryGatekeeper';
import { useScheduleStore } from '../store/useScheduleStore';

/** Something to show under a reply that the person acts on. Kept off the message text. */
export interface MessageCard {
  type: 'schedule';
  team: TeamRef;
}

export interface LookupResult {
  /** Handed back to the model. */
  text: string;
  /** The timeline's short outcome: '5 results', '54 games found'. */
  result: string;
  sources?: CapabilitySource[];
  card?: MessageCard;
}

const LOOKUPS = new Set(['web.search', 'schedule.find', 'schedule.follow']);

export function isLookup(a: AgentAction): boolean {
  return LOOKUPS.has(`${a.tool}.${a.op}`);
}

/** Two asks for the same thing, so a model going in circles can be stopped. */
export function lookupKey(a: AgentAction): string {
  const asked = String(a.query ?? `${a.team ?? ''} ${a.league ?? ''}`).toLowerCase().replace(/\s+/g, ' ').trim();
  return `${a.tool}.${a.op}:${asked}`;
}

/** The timeline line, while it runs and after. */
export function lookupLabel(a: AgentAction): { running: string; done: string; detail: string } {
  if (a.tool === 'web') return { running: 'Searching the web', done: 'Searched the web', detail: String(a.query ?? '') };
  return { running: 'Looking up the schedule', done: 'Looked up the schedule', detail: String(a.team ?? '') };
}

/** The same, for lookups the app starts itself because the request plainly asks for one. */
export function routeLabel(route: ToolRoute, fallback: string): { running: string; done: string } {
  const labels: Partial<Record<ToolRoute, [string, string]>> = {
    memory_search: ['Searching your notes', 'Searched your notes'],
    web_search: ['Searching the web', 'Searched the web'],
    browser: ['Browsing the web', 'Browsed the web'],
    files: ['Reading your files', 'Read your files'],
    calendar: ['Checking your calendar', 'Checked your calendar'],
    mail: ['Checking your mail', 'Checked your mail'],
    preview: ['Looking at the preview', 'Looked at the preview'],
    screen_recall: ['Checking what was on screen', 'Checked what was on screen'],
  };
  const [running, done] = labels[route] ?? [fallback, fallback];
  return { running, done };
}

/** Routes that read what someone other than the user wrote (trust §3: it may try to give orders). */
export const OUTSIDE_ROUTES: ReadonlySet<ToolRoute> = new Set<ToolRoute>(['web_search', 'browser', 'mail', 'integrations', 'screen_recall']);

/** A capability's own status text ("🌐 Browsing · step 2/8") without the leading icon and title. */
export function plainStatus(status: string): string {
  const [first, ...rest] = status.replace(/^[^\p{L}\d]+/u, '').split(' · ');
  return rest.join(' · ') || first;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Lookups run without asking, even after outside content has been read: refining a search is most of
 * what makes one useful, and they change nothing. The query is always shown in the timeline.
 */
export async function runLookup(a: AgentAction, ctx: CapabilityContext): Promise<LookupResult> {
  if (a.tool === 'web') {
    const found = await webSearchCapability.execute({ ...ctx, userMsg: { ...ctx.userMsg, content: String(a.query) } });
    return {
      text: found.toolData.trim() || 'No results.',
      result: found.sources.length ? plural(found.sources.length, 'result') : 'Nothing found',
      sources: found.sources,
    };
  }

  const asked = String(a.team);
  const teams = await findTeams(asked, a.league ? String(a.league) : undefined, ctx.signal);
  if (!teams.length) {
    return { text: `No team matches "${asked}". Ask the user which team and league they mean.`, result: 'No match' };
  }
  if (teams.length > 1) {
    const names = teams.slice(0, 8).map(t => `- ${t.name} (${leagueByPath(t.league)?.name})`).join('\n');
    return { text: `"${asked}" could be any of these. Ask the user which one:\n${names}`, result: plural(teams.length, 'possible team') };
  }

  const [team] = teams;
  const schedule = await getSchedule(team, { signal: ctx.signal });
  const count = upcomingGames(schedule.games).length;
  const text = describeSchedule(schedule);
  const result = count ? `${plural(count, 'game')} found` : 'No upcoming games';
  if (a.op !== 'follow') return { text, result };

  const following = useScheduleStore.getState().follows.find(f => f.id === teamKey(team));
  const state = following
    ? 'These games are already on the user\'s calendar. A card on screen lets them change that.'
    : count
      ? `The user now sees a card with these games and an "Add ${plural(count, 'game')}" button, plus a switch to keep them up to date. `
        + 'NOTHING is on their calendar yet and it won\'t be until they press Add, so do not say you added anything. Point them to the button in one or two sentences.'
      : 'There is nothing to add yet. The card lets the user turn on updates so games appear when they are announced.';
  return { text: `${text}\n\n${state}`, result, card: { type: 'schedule', team } };
}
