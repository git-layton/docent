// One-time events in Docent's own calendar. (Yearly ones are covered by connectors.test.ts.)
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { localCalendar } from '../../services/connectors/backends/local';
import { executeAgentAction } from '../../services/agentActions';
import { __resetReceipts, useReceiptStore } from '../../services/receipts';
import { eventDays, localDayOf } from '../../lib/dates';
import { useTaskStore } from '../../store/useTaskStore';
import { db } from '../../services/database';

vi.stubEnv('TZ', 'America/Indiana/Indianapolis');

const saved = () => useTaskStore.getState().calendarEvents;
const late = { title: 'Late game', start: '2026-12-21T22:00', end: '2026-12-22T00:30', allDay: false };

beforeEach(() => {
  localStorage.clear();
  __resetReceipts();
  useTaskStore.setState({ calendarEvents: [], recurringEvents: [] });
});

describe('local days', () => {
  it('files a time by the day it is here, not in UTC', () => {
    expect(localDayOf('2026-12-22T03:00:00Z')).toBe('2026-12-21');
    expect(localDayOf('2026-12-22')).toBe('2026-12-22');
  });

  it('covers every day of a multi-day event, and one day for a late night', () => {
    expect(eventDays({ start: '2026-12-24', end: '2026-12-26', allDay: true })).toEqual(['2026-12-24', '2026-12-25', '2026-12-26']);
    expect(eventDays(late)).toEqual(['2026-12-21']);
    expect(eventDays({ start: '2026-12-21T09:00', end: '2026-12-23T00:00', allDay: false })).toEqual(['2026-12-21', '2026-12-22']);
  });
});

describe('localCalendar', () => {
  it('stores a one-time event once, with its time, not as a yearly all-day event', async () => {
    const id = await localCalendar.createEvent({ ...late, recurrence: 'none' });
    expect(useTaskStore.getState().recurringEvents).toEqual([]);
    expect(await localCalendar.listEvents('2026-12-21', '2026-12-21')).toMatchObject([{ id, title: 'Late game', allDay: false }]);
    expect(await localCalendar.listEvents('2026-12-22', '2026-12-31')).toEqual([]);
    expect(await localCalendar.listEvents('2027-12-21', '2027-12-21')).toEqual([]);
  });

  it('still makes yearly events yearly', async () => {
    await localCalendar.createEvent({ title: '🎂 Ada', start: '2026-03-07', end: '2026-03-07', allDay: true, recurrence: 'yearly' });
    expect(saved()).toEqual([]);
    expect(await localCalendar.listEvents('2027-03-01', '2027-03-31')).toMatchObject([{ start: '2027-03-07', recurrence: 'yearly' }]);
  });

  it('keeps the length when only the start moves', async () => {
    const id = await localCalendar.createEvent(late);
    await localCalendar.updateEvent(id, { start: '2026-12-23T19:00' });
    expect(saved()[0]).toMatchObject({ start: new Date('2026-12-23T19:00').toISOString(), end: new Date('2026-12-23T21:30').toISOString() });
    await localCalendar.updateEvent(id, { title: 'Renamed' });
    expect(saved()[0]).toMatchObject({ title: 'Renamed', start: new Date('2026-12-23T19:00').toISOString() });
    await localCalendar.deleteEvent(id);
    expect(saved()).toEqual([]);
  });

  it("refuses a date it can't read instead of guessing", async () => {
    await expect(localCalendar.createEvent({ ...late, start: 'next Tuesday' })).rejects.toThrow("isn't a date");
    expect(saved()).toEqual([]);
  });

  it('survives a restart, and does not overwrite what another window saved', async () => {
    await localCalendar.createEvent(late);
    const other = { id: 'other', title: 'From the overlay', start: '2026-12-25', end: '2026-12-25', allDay: true };
    await db.set('calendarEvents', [...saved(), other]);
    await localCalendar.createEvent({ ...late, title: 'Second' });
    expect(saved().map(e => e.title)).toEqual(['Late game', 'From the overlay', 'Second']);

    useTaskStore.setState({ calendarEvents: [] });
    await useTaskStore.getState().hydrate();
    expect(saved()).toHaveLength(3);
  });

  it('reports a failed save', async () => {
    const set = vi.spyOn(db, 'set').mockResolvedValue(false);
    await expect(localCalendar.createEvent(late)).rejects.toThrow("Couldn't save");
    set.mockRestore();
    expect(saved()).toEqual([]);
  });
});

it('an agent-made event lands on the right day and can be undone', async () => {
  await executeAgentAction({ tool: 'calendar', op: 'create', title: 'Dinner', start: '2026-12-21T19:30' });
  expect(saved()[0]).toMatchObject({ allDay: false, end: new Date('2026-12-21T20:30').toISOString() });
  await useReceiptStore.getState().undo(useReceiptStore.getState().receipts[0].id);
  expect(saved()).toEqual([]);
});
