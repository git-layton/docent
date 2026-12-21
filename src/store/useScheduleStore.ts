import { create } from 'zustand';
import { db } from '../services/database';
import type { BackendId } from '../services/connectors/types';
import type { TeamRef } from '../services/schedules/espn';

/** One game Docent put on the calendar, and what the feed said when it was last written. */
export interface TrackedGame {
  /**
   * on: in the calendar. off: we took it out (canceled or postponed) and it may come back.
   * removed: the user deleted it, so it is never added again.
   */
  state: 'on' | 'off' | 'removed';
  eventId?: string;
  title: string;
  start: string;
  allDay: boolean;
  venue?: string;
  notes: string;
  /** When the feed first stopped listing this game. See planSync. */
  missingSince?: number;
}

export interface FollowedSchedule {
  /** teamKey(team) */
  id: string;
  team: TeamRef;
  /** The calendar the games were written to, which may not be the one selected now. */
  backend: BackendId;
  keepUpdated: boolean;
  games: Record<string, TrackedGame>;
  addedAt: number;
  /** Last time the feed was read successfully. */
  checkedAt: number;
  /** Last try, successful or not, so a dead feed isn't retried every minute. */
  triedAt?: number;
  /** Why the last check didn't work, in words the card can show. */
  problem?: string;
}

interface ScheduleStore {
  follows: FollowedSchedule[];
  hydrate: () => Promise<void>;
  /** Save one follow (added or replaced by id). Rejects if it couldn't be saved. */
  save: (follow: FollowedSchedule) => Promise<void>;
  /** Change a follow that exists. Does nothing if it was removed in the meantime. */
  patch: (id: string, patch: Partial<FollowedSchedule>) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** Ids of every calendar event a follow owns. */
  followedEventIds: () => Set<string>;
}

const KEY = 'followedSchedules';
let write: Promise<unknown> = Promise.resolve();

export const useScheduleStore = create<ScheduleStore>((set, get) => {
  // Same rule as calendar events: start from the saved list, since other windows have their own copy.
  const change = (fn: (follows: FollowedSchedule[]) => FollowedSchedule[]): Promise<void> => {
    const run = write.then(async () => {
      const saved = await db.get(KEY, null);
      const next = fn(Array.isArray(saved) ? saved : get().follows);
      if ((await db.set(KEY, next)) === false) throw new Error("Couldn't save the schedule.");
      set({ follows: next });
      import('@tauri-apps/api/event').then(({ emit }) => emit('calendar-updated')).catch(() => {});
    });
    write = run.catch(() => {});
    return run;
  };

  return {
    follows: [],
    hydrate: async () => {
      const saved = await db.get(KEY, null);
      if (Array.isArray(saved)) set({ follows: saved });
    },
    save: follow => change(all => [...all.filter(f => f.id !== follow.id), follow]),
    patch: (id, patch) => change(all => all.map(f => (f.id === id ? { ...f, ...patch } : f))),
    remove: id => change(all => all.filter(f => f.id !== id)),
    followedEventIds: () => new Set(
      get().follows.flatMap(f => Object.values(f.games)).map(g => g.eventId).filter((id): id is string => !!id),
    ),
  };
});
