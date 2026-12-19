import { describe, expect, test } from 'bun:test';
import { formatDuration, groupFor, groupMeetingsByDate } from '../../src/lib/meeting-dates';

// Local times, so the tests don't depend on the machine's time zone.
const now = new Date(2026, 11, 19, 15, 0); // Saturday, December 19, 2026
const at = (month: number, day: number, hour = 10, year = 2026) => new Date(year, month, day, hour, 0);

describe('meeting date groups', () => {
  test('labels days relative to today', () => {
    expect(groupFor(at(11, 19, 1), now).label).toBe('Today');
    expect(groupFor(at(11, 18, 23), now).label).toBe('Yesterday');
    expect(groupFor(at(11, 16), now).label).toBe('Wednesday');
    expect(groupFor(at(11, 13), now).label).toBe('Sunday');
    expect(groupFor(at(11, 12), now).label).toBe('Earlier in December');
    expect(groupFor(at(10, 30), now).label).toBe('November');
    expect(groupFor(at(10, 30, 10, 2025), now).label).toBe('November 2025');
  });

  test('groups newest first and puts undated meetings last', () => {
    const meetings = [
      { id: 'a', title: 'Old', createdAt: at(10, 2).toISOString() },
      { id: 'b', title: 'No date' },
      { id: 'c', title: 'Morning', createdAt: at(11, 19, 9).toISOString() },
      { id: 'd', title: 'Afternoon', createdAt: at(11, 19, 14).toISOString() },
      { id: 'e', title: 'Bad date', createdAt: 'not a date' },
      { id: 'f', title: 'Earlier', createdAt: at(11, 3).toISOString() },
      { id: 'g', title: 'Also earlier', createdAt: at(11, 5).toISOString() },
    ];
    const groups = groupMeetingsByDate(meetings, now);
    expect(groups.map((g) => g.label)).toEqual(['Today', 'Earlier in December', 'November', 'Older']);
    expect(groups[0].meetings.map((m) => m.id)).toEqual(['d', 'c']);
    expect(groups[1].meetings.map((m) => m.id)).toEqual(['g', 'f']);
    expect(groups[3].meetings.map((m) => m.id).sort()).toEqual(['b', 'e']);
  });
});

describe('meeting length', () => {
  test('formats seconds for people', () => {
    expect(formatDuration(null)).toBeNull();
    expect(formatDuration(0)).toBeNull();
    expect(formatDuration(42)).toBe('42 sec');
    expect(formatDuration(1932)).toBe('32 min');
    expect(formatDuration(3600)).toBe('1 hr');
    expect(formatDuration(3900)).toBe('1 hr 5 min');
  });
});
