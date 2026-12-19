import { differenceInCalendarDays, format, isSameMonth, isSameYear, isValid, parseISO } from 'date-fns';

/** The fields of a meeting that date grouping needs. */
export interface DatedMeeting {
  id: string;
  title: string;
  createdAt?: string;
  durationSeconds?: number | null;
}

export interface MeetingGroup<T extends DatedMeeting> {
  key: string;
  label: string;
  meetings: T[];
}

/** Parse a meeting's createdAt, or null when it is missing or invalid. */
export function meetingDate(meeting: DatedMeeting): Date | null {
  if (!meeting.createdAt) return null;
  const date = parseISO(meeting.createdAt);
  return isValid(date) ? date : null;
}

/** Local calendar day as yyyy-MM-dd, used to match meetings to calendar cells. */
export function dayKey(date: Date): string {
  return format(date, 'yyyy-MM-dd');
}

/**
 * The sidebar heading for a day, in local time: Today, Yesterday, the
 * weekday for the past week, "Earlier in <month>" for the rest of this
 * month, then the month (with the year when it isn't this year).
 */
export function groupFor(date: Date, now: Date): { key: string; label: string } {
  const daysAgo = differenceInCalendarDays(now, date);
  if (daysAgo <= 0) return { key: 'today', label: 'Today' };
  if (daysAgo === 1) return { key: 'yesterday', label: 'Yesterday' };
  if (daysAgo < 7) return { key: `day-${dayKey(date)}`, label: format(date, 'EEEE') };
  if (isSameMonth(date, now)) return { key: 'earlier-this-month', label: `Earlier in ${format(date, 'MMMM')}` };
  if (isSameYear(date, now)) return { key: `month-${format(date, 'yyyy-MM')}`, label: format(date, 'MMMM') };
  return { key: `month-${format(date, 'yyyy-MM')}`, label: format(date, 'MMMM yyyy') };
}

/**
 * Group meetings under date headings, newest first. Meetings without a
 * date go last under "Older".
 */
export function groupMeetingsByDate<T extends DatedMeeting>(meetings: T[], now: Date = new Date()): MeetingGroup<T>[] {
  const dated = meetings
    .map((meeting) => ({ meeting, date: meetingDate(meeting) }))
    .sort((a, b) => (b.date?.getTime() ?? -Infinity) - (a.date?.getTime() ?? -Infinity));

  const groups: MeetingGroup<T>[] = [];
  const byKey = new Map<string, MeetingGroup<T>>();
  for (const { meeting, date } of dated) {
    const { key, label } = date ? groupFor(date, now) : { key: 'undated', label: 'Older' };
    let group = byKey.get(key);
    if (!group) {
      group = { key, label, meetings: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.meetings.push(meeting);
  }
  return groups;
}

/** "1:12 PM" in the person's own locale. */
export function formatMeetingTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** "45 sec", "12 min", "1 hr 5 min"; null when there is no length. */
export function formatDuration(seconds?: number | null): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} sec`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
}

/** The small line under a meeting's title: "1:12 PM · 32 min". */
export function meetingSubtitle(meeting: DatedMeeting): string | null {
  const date = meetingDate(meeting);
  const parts = [date ? formatMeetingTime(date) : null, formatDuration(meeting.durationSeconds)].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}
