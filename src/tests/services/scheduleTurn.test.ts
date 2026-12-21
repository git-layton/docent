// "Add all the Pacers games to my calendar", start to finish: a scripted model, the real lookup code and a
// trimmed copy of the real feed.
import { beforeEach, expect, it, vi } from 'vitest';
import feed from '../fixtures/espnPacers.json';

const get = async (url: string) => {
  if (url.includes('/basketball/nba/teams?')) return { sports: [{ leagues: [{ teams: feed.nbaTeams }] }] };
  if (url.includes('/teams?')) return { sports: [{ leagues: [{ teams: [] }] }] };
  if (url.endsWith('seasontype=2')) return feed.pacersRegular;
  return { events: [] };
};
vi.mock('../../services/schedules/espn', async importActual => {
  const real = await importActual<typeof import('../../services/schedules/espn')>();
  return {
    ...real,
    findTeams: (q: string, league?: string) => real.findTeams(q, league, undefined, get),
    getSchedule: (team: any) => real.getSchedule(team, { get }),
  };
});

import { runAgentTurn, type TurnMessage } from '../../services/agentTurn';
import { runLookup } from '../../services/lookups';
import { useTaskStore } from '../../store/useTaskStore';
import { useScheduleStore } from '../../store/useScheduleStore';

const follow = (team: string) => '```forge:action\n' + JSON.stringify({ tool: 'schedule', op: 'follow', team }) + '\n```';

async function ask(script: string[]) {
  const seen: TurnMessage[][] = [];
  const apply = vi.fn(async () => []);
  const result = await runAgentTurn({
    signal: new AbortController().signal,
    resultChars: 4000,
    generate: async extra => { seen.push([...extra]); return script[seen.length - 1]; },
    lookUp: a => runLookup(a, { userMsg: {} } as any),
    apply,
    update: () => {},
  });
  return { result, seen, apply };
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-21T04:00:00Z'), toFake: ['Date'] });
  useTaskStore.setState({ calendarEvents: [] });
  useScheduleStore.setState({ follows: [] });
  return () => vi.useRealTimers();
});

it('ends in a card with the real games, and nothing on the calendar until Add is pressed', async () => {
  const { result, seen, apply } = await ask([`<think>They have DAZN.</think>${follow('Pacers')}`, 'Here are all 54 games. Press Add to put them on your calendar.']);
  expect(result.cards).toEqual([{ type: 'schedule', team: { league: 'basketball/nba', id: '11', name: 'Indiana Pacers' } }]);
  expect(result.content).toBe('Here are all 54 games. Press Add to put them on your calendar.');
  expect(result.steps.map(s => s.result ?? s.kind)).toEqual(['reasoning', '54 games found']);
  expect(seen[1][1].content).toContain('NOTHING is on their calendar yet');
  expect(apply).not.toHaveBeenCalled();
  expect(useTaskStore.getState().calendarEvents).toEqual([]);
});

it('asks which team instead of guessing', async () => {
  const { result, seen } = await ask([follow('Quidditch United'), 'Which league is that?']);
  expect(result.cards).toEqual([]);
  expect(seen[1][1].content).toContain('No team matches');
});
