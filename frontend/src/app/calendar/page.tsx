'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  isToday,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import { CalendarDays, CalendarRange, ChevronLeft, ChevronRight, Clock, FileText } from 'lucide-react';
import { WeekRecapDialog } from '@/components/Recap/WeekRecapDialog';
import { useSidebar, type CurrentMeeting } from '@/components/Sidebar/SidebarProvider';
import { dayKey, formatDuration, formatMeetingTime, meetingDate } from '@/lib/meeting-dates';

interface MeetingPreview {
  meetingId: string;
  preview: string | null;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function CalendarPage() {
  const router = useRouter();
  const { meetings, setCurrentMeeting } = useSidebar();
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [selectedDay, setSelectedDay] = useState(() => new Date());
  const [previews, setPreviews] = useState<Record<string, string | null>>({});
  const [recapOpen, setRecapOpen] = useState(false);

  // Meetings by local day, each day's list in time order.
  const meetingsByDay = useMemo(() => {
    const map = new Map<string, { meeting: CurrentMeeting; date: Date }[]>();
    for (const meeting of meetings) {
      const date = meetingDate(meeting);
      if (!date) continue;
      const key = dayKey(date);
      const list = map.get(key) ?? [];
      list.push({ meeting, date });
      map.set(key, list);
    }
    map.forEach((list) => list.sort((a, b) => a.date.getTime() - b.date.getTime()));
    return map;
  }, [meetings]);

  const days = useMemo(
    () => eachDayOfInterval({ start: startOfWeek(startOfMonth(month)), end: endOfWeek(endOfMonth(month)) }),
    [month],
  );

  const monthCount = useMemo(
    () => days.filter((day) => isSameMonth(day, month)).reduce((n, day) => n + (meetingsByDay.get(dayKey(day))?.length ?? 0), 0),
    [days, month, meetingsByDay],
  );

  const selected = meetingsByDay.get(dayKey(selectedDay)) ?? [];
  const missingPreviews = selected.map(({ meeting }) => meeting.id).filter((id) => !(id in previews));

  // Load summary previews for the selected day's meetings.
  useEffect(() => {
    if (missingPreviews.length === 0) return;
    let cancelled = false;
    invoke<MeetingPreview[]>('api_get_meeting_previews', { meetingIds: missingPreviews })
      .then((rows) => {
        if (cancelled) return;
        setPreviews((prev) => {
          const next = { ...prev };
          for (const row of rows) next[row.meetingId] = row.preview;
          return next;
        });
      })
      .catch((error) => console.warn('[Calendar] Could not load meeting previews:', error));
    return () => {
      cancelled = true;
    };
    // missingPreviews is derived from these; joining keeps the effect stable.
  }, [missingPreviews.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectDay = (day: Date) => {
    setSelectedDay(day);
    if (!isSameMonth(day, month)) setMonth(startOfMonth(day));
  };

  const goToToday = () => {
    const today = new Date();
    setMonth(startOfMonth(today));
    setSelectedDay(today);
  };

  const openMeeting = (meeting: CurrentMeeting) => {
    setCurrentMeeting({ id: meeting.id, title: meeting.title });
    router.push(`/meeting-details?id=${meeting.id}`);
  };

  return (
    <div className="flex h-screen flex-col bg-gray-50">
      {/* Header */}
      <div className="flex-shrink-0 border-b border-brand-border px-8 py-4">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="font-display text-xs uppercase tracking-[0.25em] text-brand-teal-ink">★ Calendar ★</p>
            <h1 className="font-display text-lg font-bold uppercase tracking-[0.02em] text-gray-900">
              {format(month, 'MMMM yyyy')}
            </h1>
            <p className="text-xs text-gray-500">
              {monthCount === 0 ? 'No meetings this month' : `${monthCount} meeting${monthCount === 1 ? '' : 's'} this month`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setRecapOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-teal-ink px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
            >
              <CalendarRange className="h-3.5 w-3.5" />
              Recap my week
            </button>
            <button
              type="button"
              onClick={goToToday}
              className="rounded-lg border border-brand-border px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => setMonth((m) => addMonths(m, -1))}
              className="rounded-lg border border-brand-border p-1.5 text-gray-700 hover:bg-gray-100"
              aria-label="Previous month"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setMonth((m) => addMonths(m, 1))}
              className="rounded-lg border border-brand-border p-1.5 text-gray-700 hover:bg-gray-100"
              aria-label="Next month"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* Month grid */}
        <div className="flex min-w-0 flex-1 flex-col p-6">
          <div className="grid grid-cols-7 pb-2">
            {WEEKDAYS.map((name) => (
              <div key={name} className="px-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                {name}
              </div>
            ))}
          </div>
          <div className="grid flex-1 auto-rows-fr grid-cols-7 overflow-hidden rounded-xl border border-brand-border bg-white">
            {days.map((day) => {
              const dayMeetings = meetingsByDay.get(dayKey(day)) ?? [];
              const inMonth = isSameMonth(day, month);
              const isSelected = isSameDay(day, selectedDay);
              const today = isToday(day);
              return (
                <button
                  key={day.toISOString()}
                  type="button"
                  onClick={() => selectDay(day)}
                  aria-label={`${format(day, 'EEEE, MMMM d')}: ${dayMeetings.length} meeting${dayMeetings.length === 1 ? '' : 's'}`}
                  aria-pressed={isSelected}
                  className={`flex min-h-0 flex-col items-stretch gap-1 overflow-hidden border-b border-r border-brand-border p-1.5 text-left transition-colors ${
                    isSelected ? 'bg-brand-teal/15' : 'hover:bg-gray-50'
                  } ${inMonth ? '' : 'opacity-40'}`}
                >
                  <span
                    className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${
                      today ? 'bg-brand-orange text-white' : 'text-gray-700'
                    }`}
                  >
                    {format(day, 'd')}
                  </span>
                  {dayMeetings.slice(0, 2).map(({ meeting }) => (
                    <span
                      key={meeting.id}
                      className="truncate rounded bg-brand-teal/20 px-1.5 py-0.5 text-[11px] font-medium text-brand-teal-ink"
                    >
                      {meeting.title}
                    </span>
                  ))}
                  {dayMeetings.length > 2 && (
                    <span className="px-1.5 text-[11px] font-medium text-gray-500">+{dayMeetings.length - 2} more</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Selected day */}
        <aside className="flex w-80 flex-shrink-0 flex-col border-l border-brand-border">
          <div className="border-b border-brand-border px-5 py-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
              {isToday(selectedDay) ? 'Today' : format(selectedDay, 'EEEE')}
            </p>
            <h2 className="text-base font-semibold text-gray-900">{format(selectedDay, 'MMMM d, yyyy')}</h2>
          </div>
          <div className="flex-1 overflow-y-auto p-3">
            {selected.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-gray-500">
                <CalendarDays className="h-6 w-6 text-gray-400" />
                No meetings on this day.
              </div>
            ) : (
              <ul className="space-y-2">
                {selected.map(({ meeting, date }) => {
                  const length = formatDuration(meeting.durationSeconds);
                  const preview = previews[meeting.id];
                  return (
                    <li key={meeting.id}>
                      <button
                        type="button"
                        onClick={() => openMeeting(meeting)}
                        className="w-full rounded-lg border border-brand-border bg-white p-3 text-left shadow-sm transition-colors hover:border-brand-teal"
                      >
                        <div className="flex items-center gap-1.5 text-xs text-gray-500">
                          <Clock className="h-3 w-3" />
                          <span>{formatMeetingTime(date)}</span>
                          {length && <span>· {length}</span>}
                        </div>
                        <div className="mt-1 flex items-start gap-1.5">
                          <FileText className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-brand-teal-ink" />
                          <span className="text-sm font-semibold text-gray-900">{meeting.title}</span>
                        </div>
                        {preview && <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-gray-600">{preview}</p>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      </div>
      <WeekRecapDialog open={recapOpen} onOpenChange={setRecapOpen} />
    </div>
  );
}
