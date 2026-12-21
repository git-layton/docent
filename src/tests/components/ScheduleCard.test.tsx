import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import feed from '../fixtures/espnPacers.json';

const { load } = vi.hoisted(() => ({ load: { get: null as null | ((url: string) => Promise<any>) } }));
vi.mock('../../services/schedules/espn', async importActual => {
  const real = await importActual<typeof import('../../services/schedules/espn')>();
  return { ...real, getSchedule: (team: any) => real.getSchedule(team, { get: load.get! }) };
});

import { ScheduleCard } from '../../components/ScheduleCard';
import { useScheduleStore } from '../../store/useScheduleStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useTaskStore } from '../../store/useTaskStore';
import { useUIStore } from '../../store/useUIStore';
import { __resetReceipts } from '../../services/receipts';

const TEAM = { league: 'basketball/nba', id: '11', name: 'Indiana Pacers' };
const real = async (url: string) => (url.endsWith('seasontype=2') ? feed.pacersRegular : { events: [] });
const events = () => useTaskStore.getState().calendarEvents;
const press = (name: RegExp | string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

beforeEach(() => {
  localStorage.clear();
  __resetReceipts();
  vi.useFakeTimers({ now: Date.parse('2026-12-21T04:00:00Z'), toFake: ['Date'] });
  useTaskStore.setState({ calendarEvents: [], recurringEvents: [], tasks: [] });
  useScheduleStore.setState({ follows: [] });
  useSettingsStore.setState({ integrations: {} as any });
  load.get = real;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('shows the real games and adds none until Add is pressed', async () => {
  render(<ScheduleCard team={TEAM} />);
  expect(screen.getByRole('status')).toHaveTextContent('Getting the schedule…');
  await screen.findByRole('button', { name: 'Add 54 games' });
  expect(screen.getAllByRole('listitem')).toHaveLength(4);
  expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('DAZN IND');
  expect(events()).toEqual([]);

  await press('Add 54 games');
  await vi.waitFor(() => expect(events()).toHaveLength(54));
  expect(await screen.findByText(/54 games on your calendar/)).toBeInTheDocument();
  expect(useScheduleStore.getState().follows[0].keepUpdated).toBe(true);
});

it('one Undo takes them all back, and the card offers them again', async () => {
  render(<ScheduleCard team={TEAM} />);
  await screen.findByRole('button', { name: 'Add 54 games' });
  await press('Add 54 games');
  await vi.waitFor(() => expect(useUIStore.getState().toastAction?.label).toBe('Undo'));
  await act(async () => { useUIStore.getState().toastAction!.onClick(); });
  await vi.waitFor(() => expect(events()).toEqual([]));
  expect(await screen.findByRole('button', { name: 'Add 54 games' })).toBeInTheDocument();
});

it('respects the switch, before and after adding', async () => {
  render(<ScheduleCard team={TEAM} />);
  await screen.findByRole('button', { name: 'Add 54 games' });
  fireEvent.click(screen.getByRole('switch'));
  await press('Add 54 games');
  await vi.waitFor(() => expect(useScheduleStore.getState().follows[0]?.keepUpdated).toBe(false));
  await screen.findByText(/on your calendar/);
  await act(async () => { fireEvent.click(screen.getByRole('switch')); });
  await vi.waitFor(() => expect(useScheduleStore.getState().follows[0].keepUpdated).toBe(true));
});

it('can try again after a failure', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  load.get = async () => { throw new Error('offline'); };
  render(<ScheduleCard team={TEAM} />);
  await screen.findByText(/Couldn't get the schedule/);
  expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull();
  load.get = real;
  await press('Try again');
  expect(await screen.findByRole('button', { name: 'Add 54 games' })).toBeInTheDocument();
});

it('offers to wait when nothing is scheduled, and says why updates stopped', async () => {
  load.get = async () => ({ events: [] });
  const { unmount } = render(<ScheduleCard team={TEAM} />);
  await press(await screen.findByRole('button', { name: 'Add games when announced' }).then(b => b.textContent!));
  expect(await screen.findByText(/when they're announced/)).toBeInTheDocument();
  unmount();

  useScheduleStore.setState({ follows: [{ id: 'basketball/nba/11', team: TEAM, backend: 'local', keepUpdated: false, games: {}, addedAt: 0, checkedAt: 0, problem: 'I stopped updating them.' }] });
  load.get = real;
  render(<ScheduleCard team={TEAM} />);
  expect(await screen.findByText('I stopped updating them.')).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Add 54 games' })).toBeInTheDocument();
});
