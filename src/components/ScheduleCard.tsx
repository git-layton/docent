import { useEffect, useMemo, useState } from 'react';
import { CalendarCheck, CalendarPlus, Loader2 } from 'lucide-react';
import { channelLabel, getSchedule, leagueByPath, teamKey, upcomingGames, type TeamRef, type TeamSchedule } from '../services/schedules/espn';
import { addSchedule, removeSchedule } from '../services/schedules/sync';
import { useReceiptStore } from '../services/receipts';
import { useScheduleStore } from '../store/useScheduleStore';
import { useUIStore } from '../store/useUIStore';
import { eventMs, eventWhenLabel, todayISO } from '../lib/dates';

interface Row { key: string; title: string; start: string; allDay: boolean; channels: string }

const FIRST = 4;
const games = (n: number) => `${n} game${n === 1 ? '' : 's'}`;
const isAhead = (g: { start: string; allDay: boolean }) => (g.allDay ? g.start >= todayISO() : eventMs(g.start) > Date.now());

/**
 * A team's games, offered for the calendar. The dates shown and written both come straight from the
 * league schedule; the model only named the team. Nothing is added until Add is pressed, and pressing
 * it is also the permission to keep that one team current while the switch is on.
 */
export function ScheduleCard({ team }: { team: TeamRef }) {
  const follow = useScheduleStore(s => s.follows.find(f => f.id === teamKey(team)));
  const [schedule, setSchedule] = useState<TeamSchedule | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [keepUpdated, setKeepUpdated] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const mine: Row[] = useMemo(() => Object.entries(follow?.games ?? {})
    .filter(([, g]) => g.state === 'on' && isAhead(g))
    .map(([key, g]) => ({ key, title: g.title, start: g.start, allDay: g.allDay, channels: g.notes.split('Channels: ')[1] ?? '' }))
    .sort((a, b) => eventMs(a.start) - eventMs(b.start)), [follow]);
  // Followed with nothing coming up still counts while updates are on: it's waiting for new games.
  const added = !!follow && (mine.length > 0 || follow.keepUpdated);

  const { league, id, name } = team;
  useEffect(() => {
    if (added) return;
    const stop = new AbortController();
    setFailed(false);
    getSchedule({ league, id, name }, { signal: stop.signal })
      .then(s => { if (!stop.signal.aborted) setSchedule(s); })
      .catch(e => {
        if (stop.signal.aborted) return;
        console.warn('[schedules] card could not load:', e);
        setFailed(true);
      });
    return () => stop.abort();
  }, [added, league, id, name, attempt]);

  const offered: Row[] = useMemo(() => (schedule ? upcomingGames(schedule.games) : [])
    .map(g => ({ key: g.id, title: g.title, start: g.start, allDay: g.allDay, channels: channelLabel(g) })), [schedule]);
  const rows = added ? mine : offered;
  const loading = !added && !schedule && !failed;

  // What gets toasted, and never a stuck button if it fails.
  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); }
    catch (e: any) { useUIStore.getState().showToast(`Couldn't ${what}: ${e?.message ?? e}`); }
    finally { setBusy(false); }
  };
  const add = () => run('add the games', async () => {
    const { added: n, receiptId } = await addSchedule(schedule!, keepUpdated || !offered.length);
    if (n) useUIStore.getState().showToast(`Added ${games(n)} to your calendar`, receiptId && useReceiptStore.getState().isUndoable(receiptId)
      ? { label: 'Undo', onClick: () => { void run('undo that', () => useReceiptStore.getState().undo(receiptId)); } }
      : undefined);
  });
  const remove = () => run('remove the games', async () => {
    await removeSchedule(teamKey(team));
    useUIStore.getState().showToast(mine.length ? `Removed ${games(mine.length)} from your calendar` : `Stopped following the ${name}`);
  });
  const toggle = () => {
    if (!follow) { setKeepUpdated(v => !v); return; }
    void run('change that', () => useScheduleStore.getState().patch(follow.id, { keepUpdated: !follow.keepUpdated, problem: undefined }));
  };

  const status = loading ? 'Getting the schedule…'
    : failed && !added ? "Couldn't get the schedule"
    : added ? (mine.length ? `${games(mine.length)} on your calendar` : "No upcoming games. I'll add them when they're announced.")
    : offered.length ? `${offered.length} upcoming ${offered.length === 1 ? 'game' : 'games'}` : 'No upcoming games are listed yet';
  const shown = showAll ? rows : rows.slice(0, FIRST);

  return (
    <section aria-label={`${name} schedule`} className="my-3 w-full max-w-[520px] overflow-hidden rounded-xl border border-edge bg-panel text-ink">
      <header className="flex items-center gap-3 px-4 py-3">
        {added ? <CalendarCheck className="h-4 w-4 shrink-0 text-success" /> : <CalendarPlus className="h-4 w-4 shrink-0 text-accent" />}
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[14px] font-semibold">{name}</h3>
          <p role="status" className="text-[12px] text-ink-3">{[leagueByPath(league)?.name, status].filter(Boolean).join(' · ')}</p>
        </div>
        {loading && <Loader2 className="h-4 w-4 shrink-0 text-ink-3 motion-safe:animate-spin" />}
        {failed && !added && (
          <button type="button" onClick={() => setAttempt(n => n + 1)} className="shrink-0 rounded-md px-2 py-1 text-[12px] font-medium text-accent hover:bg-wash">Try again</button>
        )}
      </header>

      {rows.length > 0 && (
        <>
          <ul className={`border-t border-edge ${showAll ? 'custom-scrollbar max-h-80 overflow-y-auto' : ''}`}>
            {shown.map(g => (
              <li key={g.key} className="flex flex-wrap items-baseline gap-x-3 px-4 py-2 text-[13px] [&+li]:border-t [&+li]:border-edge/60">
                <span className="w-40 max-w-full tabular-nums text-ink-2">{eventWhenLabel(g)}{g.allDay && ' · time not set'}</span>
                <span className="min-w-[min(10rem,100%)] flex-1">
                  {g.title}
                  {g.channels && <span className="block text-[12px] text-ink-3">{g.channels}</span>}
                </span>
              </li>
            ))}
          </ul>
          {rows.length > FIRST && (
            <button type="button" onClick={() => setShowAll(v => !v)} className="w-full border-t border-edge px-4 py-2 text-left text-[12px] text-ink-3 transition-colors hover:bg-wash hover:text-ink-2">
              {showAll ? 'Show fewer' : `Show all ${rows.length}`}
            </button>
          )}
        </>
      )}

      {follow?.problem && <p className="border-t border-edge px-4 py-2 text-[12px] text-warning">{follow.problem}</p>}

      {(added || schedule) && (
        <footer className="flex flex-wrap items-center gap-3 border-t border-edge px-4 py-3">
          {(added || offered.length > 0) && (
            <button
              type="button" role="switch" aria-checked={follow && added ? follow.keepUpdated : keepUpdated} disabled={busy} onClick={toggle}
              title="Checks the league schedule once a day while Docent is open"
              className="group flex items-center gap-2 text-left text-[12px] text-ink-2 disabled:opacity-60"
            >
              <span className="relative h-[18px] w-8 shrink-0 rounded-full bg-edge-2 transition-colors group-aria-checked:bg-accent">
                <span className="absolute left-0.5 top-0.5 h-3.5 w-3.5 rounded-full bg-panel shadow-sm transition-transform motion-reduce:transition-none group-aria-checked:translate-x-3.5" />
              </span>
              Keep up to date
            </button>
          )}
          <span className="flex-1" />
          {added ? (
            <button type="button" disabled={busy} onClick={remove} className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-ink-3 transition-colors hover:bg-wash hover:text-ink disabled:opacity-60">
              {mine.length ? 'Remove' : 'Stop'}
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={add} className="flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-[13px] font-medium text-on-accent transition-colors hover:bg-accent-strong disabled:opacity-60">
              {busy && <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" />}
              {offered.length ? `Add ${games(offered.length)}` : 'Add games when announced'}
            </button>
          )}
        </footer>
      )}
    </section>
  );
}
