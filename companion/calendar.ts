// Calendar: fetch the configured ICS links and expand them into upcoming events.
// The links are secrets (anyone with one can read the calendar), so they are never logged or sent to the client.

import type { CalendarData, CalEvent } from "../shared/types.ts";
import { parseICS } from "./ics.ts";

const MAX_EVENTS = 60;

export async function fetchCalendars(urls: string[], days: number, nowMs = Date.now()): Promise<CalendarData> {
  if (!urls.length) return { events: [], configured: false, at: nowMs };
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const end = new Date(startOfToday);
  end.setDate(end.getDate() + days);

  const errors: string[] = [];
  const all: CalEvent[] = [];
  await Promise.all(
    urls.map(async (url, i) => {
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(15_000),
          headers: { "User-Agent": "sidecar-deskthing-app", Accept: "text/calendar, */*" },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error("not an ICS calendar");
        const events = parseICS(text, {
          fromMs: nowMs, // drop events that already ended
          toMs: end.getTime(),
          calendarName: undefined,
        });
        for (const e of events) {
          if (!e.cal) e.cal = `Calendar ${i + 1}`;
          all.push(e);
        }
      } catch (err) {
        // Say which calendar by position only.
        errors.push(`Calendar ${i + 1}: ${err instanceof Error ? err.message : String(err)}`);
      }
    })
  );

  // The same event can appear in two shared calendars.
  const seen = new Set<string>();
  const events = all
    .sort((a, b) => a.start - b.start || Number(b.allDay) - Number(a.allDay))
    .filter((e) => {
      const k = `${e.title}|${e.start}|${e.end}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, MAX_EVENTS);

  return {
    events,
    configured: true,
    error: errors.length ? errors.join("; ") : undefined,
    at: nowMs,
  };
}
