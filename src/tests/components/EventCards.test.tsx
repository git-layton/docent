import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { EventCard, EventUpdateCard, EventDeleteCard, GcalUpdateCard, GcalDeleteCard } from '../../components/EventCards';
import { CalendarPanel } from '../../components/CalendarPanel';
import { useTaskStore } from '../../store/useTaskStore';
import { db } from '../../services/database';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

beforeEach(() => {
  localStorage.clear();
  useTaskStore.setState({ tasks: [], recurringEvents: [], calendarEvents: [] });
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 5, 15, 12, 0, 0)); // 2026-06-15
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('EventCard (one-time / multi-day)', () => {
  it('pre-fills fields from the agent payload', () => {
    render(
      <EventCard
        data={{ type: 'date', title: 'Team Offsite', dueDate: '2026-06-20', details: 'Bring laptop' }}
        onToast={() => {}}
      />,
    );
    expect((screen.getByLabelText('Event title') as HTMLInputElement).value).toBe('Team Offsite');
    expect((screen.getByLabelText('Start date') as HTMLInputElement).value).toBe('2026-06-20');
    expect((screen.getByLabelText('Details') as HTMLTextAreaElement).value).toBe('Bring laptop');
  });

  const saved = () => useTaskStore.getState().calendarEvents;
  const addToCalendar = async () => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /add event/i })); });
    await vi.waitFor(() => expect(saved()).toHaveLength(1));
  };

  it('saves a multi-day event to the calendar, not as a to-do', async () => {
    const onToast = vi.fn();
    render(
      <EventCard data={{ type: 'date', title: 'Conf', dueDate: '2026-06-20' }} onToast={onToast} />,
    );

    // User edits the fields before saving.
    fireEvent.change(screen.getByLabelText('Event title'), { target: { value: 'DevConf 2026' } });
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-06-23' } });
    fireEvent.change(screen.getByLabelText('Details'), { target: { value: 'Hotel booked' } });
    await addToCalendar();

    expect(saved()[0]).toMatchObject({ title: 'DevConf 2026', start: '2026-06-20', end: '2026-06-23', allDay: true, notes: 'Hotel booked' });
    expect(useTaskStore.getState().tasks).toEqual([]);
    expect(onToast).toHaveBeenCalledWith('Added "DevConf 2026" (Sat, Jun 20)');
  });

  it('drops an end date that is not after the start (single-day)', async () => {
    render(<EventCard data={{ type: 'date', title: 'Lunch', dueDate: '2026-06-20' }} onToast={() => {}} />);

    // End equal to start -> not a real span.
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-06-20' } });
    await addToCalendar();

    expect(saved()[0]).toMatchObject({ title: 'Lunch', start: '2026-06-20', end: '2026-06-20', allDay: true });
  });

  it('keeps the time the agent gave, and a late end runs into the next morning', async () => {
    render(<EventCard data={{ type: 'date', title: 'Late game', dueDate: '2026-06-20', time: '22:00' }} onToast={() => {}} />);
    expect((screen.getByLabelText('Start time') as HTMLInputElement).value).toBe('22:00');
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '00:30' } });
    await addToCalendar();

    expect(saved()[0]).toMatchObject({
      allDay: false,
      start: new Date('2026-06-20T22:00').toISOString(),
      end: new Date('2026-06-21T00:30').toISOString(),
    });
  });

  it('says so, and stays open, when the event could not be saved', async () => {
    const set = vi.spyOn(db, 'set').mockResolvedValue(false);
    const onToast = vi.fn();
    render(<EventCard data={{ type: 'date', title: 'Lunch', dueDate: '2026-06-20' }} onToast={onToast} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /add event/i })); });
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringContaining("Couldn't")));
    expect(screen.getByRole('button', { name: /add event/i })).toBeEnabled();
    set.mockRestore();
  });
});

describe('one-time calendar events: edit and delete', () => {
  const game = { id: 'cal-1', title: 'Pacers at Lakers', start: new Date('2026-06-20T22:00').toISOString(), end: new Date('2026-06-21T00:30').toISOString(), allDay: false };

  it('moves an event to a new date and keeps its time', async () => {
    useTaskStore.setState({ calendarEvents: [game] });
    render(<EventUpdateCard data={{ id: 'cal-1', dueDate: '2026-06-22' }} onToast={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /save changes/i })); });
    await vi.waitFor(() => expect(useTaskStore.getState().calendarEvents[0]).toMatchObject({
      title: 'Pacers at Lakers',
      start: new Date('2026-06-22T22:00').toISOString(),
      end: new Date('2026-06-23T00:30').toISOString(),
    }));
  });

  it('deletes the one that was named', async () => {
    useTaskStore.setState({ calendarEvents: [game, { ...game, id: 'cal-2', title: 'Pacers at Suns' }] });
    render(<EventDeleteCard data={{ title: 'suns' }} onToast={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^delete$/i })); });
    await vi.waitFor(() => expect(useTaskStore.getState().calendarEvents.map(e => e.id)).toEqual(['cal-1']));
  });
});

describe('EventCard (recurring)', () => {
  it('books a recurring event with an edited name and date', () => {
    const addRecurringEvent = vi.fn();
    const onToast = vi.fn();
    useTaskStore.setState({ addRecurringEvent, setShowPlanner: vi.fn() });

    render(<EventCard data={{ type: 'birthday', name: 'Mom', month: 6, day: 10 }} onToast={onToast} />);

    fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'Mother' } });
    fireEvent.change(screen.getByLabelText('Event date'), { target: { value: '2026-07-04' } });
    fireEvent.click(screen.getByRole('button', { name: /add event/i }));

    expect(addRecurringEvent).toHaveBeenCalledTimes(1);
    const arg = addRecurringEvent.mock.calls[0][0];
    expect(arg).toMatchObject({ type: 'birthday', name: 'Mother', month: 7, day: 4 });
  });
});

describe('CalendarPanel multi-day rendering', () => {
  it('shows a multi-day task on every day it spans', () => {
    useTaskStore.setState({
      tasks: [
        { id: 't-span', title: 'Vacation', completed: false, dueDate: '2026-06-10', endDate: '2026-06-13' },
      ],
    });

    render(<CalendarPanel onToast={() => {}} />);

    // The chip carries the full span in its title attribute and should appear
    // once per covered day (Jun 10, 11, 12, 13 = 4 cells).
    const chips = screen.getAllByTitle('Vacation (2026-06-10 → 2026-06-13)');
    expect(chips).toHaveLength(4);
  });

  it('does not bleed a multi-day task onto days outside its span', () => {
    useTaskStore.setState({
      tasks: [
        { id: 't-span', title: 'Trip', completed: false, dueDate: '2026-06-10', endDate: '2026-06-11' },
      ],
    });

    render(<CalendarPanel onToast={() => {}} />);

    // Jun 9 cell exists but must not contain the chip.
    const jun9 = screen.getByLabelText(`${MONTHS[5]} 9, 2026`);
    expect(jun9.querySelector('[title^="Trip"]')).toBeNull();
    expect(screen.getAllByTitle('Trip (2026-06-10 → 2026-06-11)')).toHaveLength(2);
  });
});

describe('EventUpdateCard (move / edit)', () => {
  it('reschedules a task referenced by id', () => {
    const updateTask = vi.fn();
    useTaskStore.setState({
      tasks: [{ id: 't-1', title: 'Dentist', completed: false, dueDate: '2026-06-20' }],
      updateTask,
      setShowPlanner: vi.fn(),
    });

    render(<EventUpdateCard data={{ id: 't-1', dueDate: '2026-06-25' }} onToast={() => {}} />);

    // The current value is shown and the new start is pre-filled from the payload.
    expect(screen.getByText('Dentist')).toBeInTheDocument();
    expect((screen.getByLabelText('Start date') as HTMLInputElement).value).toBe('2026-06-25');

    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    expect(updateTask).toHaveBeenCalledTimes(1);
    expect(updateTask).toHaveBeenCalledWith('t-1', expect.objectContaining({ dueDate: '2026-06-25' }));
  });

  it('falls back to a case-insensitive title match when no id is given', () => {
    const updateTask = vi.fn();
    useTaskStore.setState({
      tasks: [{ id: 't-9', title: 'Quarterly Review', completed: false, dueDate: '2026-06-20' }],
      updateTask,
      setShowPlanner: vi.fn(),
    });

    render(<EventUpdateCard data={{ title: 'quarterly review', dueDate: '2026-07-01' }} onToast={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(updateTask).toHaveBeenCalledWith('t-9', expect.objectContaining({ dueDate: '2026-07-01' }));
  });

  it('shows a not-found notice when the item cannot be resolved', () => {
    useTaskStore.setState({ tasks: [], recurringEvents: [] });
    render(<EventUpdateCard data={{ id: 'missing' }} onToast={() => {}} />);
    expect(screen.getByText(/couldn't find/i)).toBeInTheDocument();
  });
});

describe('EventDeleteCard', () => {
  it('deletes a task by id after confirmation', () => {
    const deleteTask = vi.fn();
    useTaskStore.setState({
      tasks: [{ id: 't-1', title: 'Old meeting', completed: false, dueDate: '2026-06-20' }],
      deleteTask,
    });

    const onToast = vi.fn();
    render(<EventDeleteCard data={{ id: 't-1' }} onToast={onToast} />);

    expect(screen.getByText('Old meeting')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));

    expect(deleteTask).toHaveBeenCalledWith('t-1');
    expect(onToast).toHaveBeenCalledWith('Deleted "Old meeting"');
  });

  it('deletes a recurring event by id', () => {
    const deleteRecurringEvent = vi.fn();
    useTaskStore.setState({
      tasks: [],
      recurringEvents: [{ id: 'ev-1', type: 'birthday', name: 'Grandma', month: 5, day: 2 }],
      deleteRecurringEvent,
    });

    render(<EventDeleteCard data={{ id: 'ev-1' }} onToast={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));
    expect(deleteRecurringEvent).toHaveBeenCalledWith('ev-1');
  });
});

describe('Google Calendar move/delete cards', () => {
  it('guards against a missing event id', () => {
    render(<GcalUpdateCard data={{ title: 'No id event' }} onToast={() => {}} />);
    expect(screen.getByText(/couldn't find/i)).toBeInTheDocument();
  });

  it('renders a delete confirmation for an event with an id', () => {
    render(<GcalDeleteCard data={{ eventId: 'abc123', title: 'Sync call' }} onToast={() => {}} />);
    expect(screen.getByText('Sync call')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /delete event/i })).toBeInTheDocument();
  });
});
