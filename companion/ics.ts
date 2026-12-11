// A small ICS (iCalendar) reader with recurring-event support.
// Covers what Google, iCloud and Outlook calendar links actually contain:
// time zones, all-day events, RRULE (daily/weekly/monthly/yearly with
// INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY, BYMONTH, WKST), EXDATE,
// edited single occurrences (RECURRENCE-ID) and cancelled events.
// No dependencies, so it bundles cleanly into the DeskThing app.

import type { CalEvent } from "../shared/types.ts";

type Zone = string; // IANA name, "UTC" or "local"

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

interface WallTime {
  y: number;
  m: number; // 1-12
  d: number;
  hh: number;
  mm: number;
  ss: number;
}

interface DateValue {
  wall: WallTime;
  zone: Zone;
  allDay: boolean;
}

// Outlook and Exchange feeds often use Windows zone names.
const WINDOWS_ZONES: Record<string, string> = {
  "Pacific Standard Time": "America/Los_Angeles",
  "Mountain Standard Time": "America/Denver",
  "US Mountain Standard Time": "America/Phoenix",
  "Central Standard Time": "America/Chicago",
  "Eastern Standard Time": "America/New_York",
  "Alaskan Standard Time": "America/Anchorage",
  "Hawaiian Standard Time": "Pacific/Honolulu",
  "Atlantic Standard Time": "America/Halifax",
  "GMT Standard Time": "Europe/London",
  "Greenwich Standard Time": "Atlantic/Reykjavik",
  "W. Europe Standard Time": "Europe/Berlin",
  "Romance Standard Time": "Europe/Paris",
  "Central Europe Standard Time": "Europe/Budapest",
  "Central European Standard Time": "Europe/Warsaw",
  "E. Europe Standard Time": "Europe/Chisinau",
  "FLE Standard Time": "Europe/Kiev",
  "GTB Standard Time": "Europe/Bucharest",
  "Russian Standard Time": "Europe/Moscow",
  "India Standard Time": "Asia/Kolkata",
  "China Standard Time": "Asia/Shanghai",
  "Tokyo Standard Time": "Asia/Tokyo",
  "Singapore Standard Time": "Asia/Singapore",
  "AUS Eastern Standard Time": "Australia/Sydney",
  "New Zealand Standard Time": "Pacific/Auckland",
  "Arabian Standard Time": "Asia/Dubai",
  "UTC": "UTC",
};

const DAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const DAY_MS = 86400000;
const MAX_DAYS_SCANNED = 366 * 25;

// ---------- line parsing ----------

function unfold(text: string): string[] {
  const raw = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of raw) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && out.length) {
      out[out.length - 1] += line.slice(1);
    } else if (line.length) {
      out.push(line);
    }
  }
  return out;
}

function parseLine(line: string): Prop | null {
  // NAME;PARAM=VALUE;PARAM="QUOTED:VALUE":VALUE
  let i = 0;
  let inQuote = false;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === ":" && !inQuote) break;
  }
  if (i >= line.length) return null;
  const head = line.slice(0, i);
  const value = line.slice(i + 1);
  const parts = head.split(";");
  const name = parts[0].toUpperCase();
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name, params, value };
}

function unescapeText(v: string): string {
  return v.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").trim();
}

// ---------- time zones ----------

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function zoneOffsetMs(epochMs: number, zone: string): number {
  let dtf = dtfCache.get(zone);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    dtfCache.set(zone, dtf);
  }
  const p: Record<string, number> = {};
  for (const part of dtf.formatToParts(new Date(epochMs))) {
    if (part.type !== "literal") p[part.type] = Number(part.value);
  }
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

function isValidZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function normalizeZone(tzid: string | undefined): Zone {
  if (!tzid) return "local";
  const cleaned = tzid.replace(/^\/+/, "").trim();
  if (WINDOWS_ZONES[cleaned]) return WINDOWS_ZONES[cleaned];
  if (isValidZone(cleaned)) return cleaned;
  return "local";
}

export function wallToEpochMs(w: WallTime, zone: Zone): number {
  if (zone === "local") {
    return new Date(w.y, w.m - 1, w.d, w.hh, w.mm, w.ss).getTime();
  }
  const guess = Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm, w.ss);
  if (zone === "UTC") return guess;
  let epoch = guess - zoneOffsetMs(guess, zone);
  const second = zoneOffsetMs(epoch, zone);
  if (guess - second !== epoch) epoch = guess - second;
  return epoch;
}

// ---------- values ----------

function parseDateValue(prop: Prop, calendarZone: Zone): DateValue | null {
  const v = prop.value.trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(v);
  if (!m) return null;
  const wall: WallTime = {
    y: +m[1],
    m: +m[2],
    d: +m[3],
    hh: m[4] ? +m[4] : 0,
    mm: m[5] ? +m[5] : 0,
    ss: m[6] ? +m[6] : 0,
  };
  const allDay = !m[4] || prop.params.VALUE === "DATE";
  let zone: Zone;
  if (allDay) zone = "local";
  else if (m[7]) zone = "UTC";
  else if (prop.params.TZID) zone = normalizeZone(prop.params.TZID);
  else zone = calendarZone;
  return { wall, zone, allDay };
}

function parseDurationMs(v: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  const ms =
    (+(m[2] || 0) * 7 + +(m[3] || 0)) * DAY_MS +
    +(m[4] || 0) * 3600000 +
    +(m[5] || 0) * 60000 +
    +(m[6] || 0) * 1000;
  return sign * ms;
}

interface Rule {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  count?: number;
  untilMs?: number;
  byDay?: { n: number; day: number }[]; // n = 0 means every such weekday
  byMonthDay?: number[];
  byMonth?: number[];
  wkst: number;
}

function parseRule(v: string, calendarZone: Zone): Rule | null {
  const parts: Record<string, string> = {};
  for (const kv of v.split(";")) {
    const eq = kv.indexOf("=");
    if (eq > 0) parts[kv.slice(0, eq).toUpperCase()] = kv.slice(eq + 1);
  }
  const freq = parts.FREQ as Rule["freq"];
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) return null;
  const rule: Rule = {
    freq,
    interval: Math.max(1, parseInt(parts.INTERVAL || "1", 10) || 1),
    wkst: Math.max(0, DAY_CODES.indexOf((parts.WKST || "MO").toUpperCase())),
  };
  if (parts.COUNT) rule.count = parseInt(parts.COUNT, 10);
  if (parts.UNTIL) {
    const until = parseDateValue({ name: "UNTIL", params: {}, value: parts.UNTIL }, calendarZone);
    if (until) {
      // A date-only UNTIL includes that whole day.
      const end = until.allDay ? { ...until.wall, hh: 23, mm: 59, ss: 59 } : until.wall;
      rule.untilMs = wallToEpochMs(end, until.allDay ? "local" : until.zone);
    }
  }
  if (parts.BYDAY) {
    rule.byDay = [];
    for (const item of parts.BYDAY.split(",")) {
      const m = /^([+-]?\d{1,2})?([A-Z]{2})$/i.exec(item.trim());
      if (!m) continue;
      const day = DAY_CODES.indexOf(m[2].toUpperCase());
      if (day >= 0) rule.byDay.push({ n: m[1] ? parseInt(m[1], 10) : 0, day });
    }
  }
  if (parts.BYMONTHDAY) rule.byMonthDay = parts.BYMONTHDAY.split(",").map((x) => parseInt(x, 10)).filter((x) => !isNaN(x));
  if (parts.BYMONTH) rule.byMonth = parts.BYMONTH.split(",").map((x) => parseInt(x, 10)).filter((x) => !isNaN(x));
  return rule;
}

// ---------- calendar-date helpers (pure date math in UTC) ----------

function dayNumber(y: number, m: number, d: number): number {
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
}

function fromDayNumber(n: number): { y: number; m: number; d: number; dow: number } {
  const date = new Date(n * DAY_MS);
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate(), dow: date.getUTCDay() };
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function weekStart(n: number, wkst: number): number {
  const dow = fromDayNumber(n).dow;
  return n - ((dow - wkst + 7) % 7);
}

function matchesByDayInPeriod(
  dt: { y: number; m: number; d: number; dow: number },
  byDay: { n: number; day: number }[],
  period: "month" | "year"
): boolean {
  for (const { n, day } of byDay) {
    if (dt.dow !== day) continue;
    if (n === 0) return true;
    if (period === "month") {
      const nth = Math.floor((dt.d - 1) / 7) + 1;
      const fromEnd = -(Math.floor((daysInMonth(dt.y, dt.m) - dt.d) / 7) + 1);
      if (n === nth || n === fromEnd) return true;
    } else {
      const dayOfYear = dayNumber(dt.y, dt.m, dt.d) - dayNumber(dt.y, 1, 1) + 1;
      const daysInYear = dayNumber(dt.y + 1, 1, 1) - dayNumber(dt.y, 1, 1);
      const nth = Math.floor((dayOfYear - 1) / 7) + 1;
      const fromEnd = -(Math.floor((daysInYear - dayOfYear) / 7) + 1);
      if (n === nth || n === fromEnd) return true;
    }
  }
  return false;
}

function matchesMonthDay(dt: { y: number; m: number; d: number }, list: number[]): boolean {
  const dim = daysInMonth(dt.y, dt.m);
  return list.some((x) => (x > 0 ? x === dt.d : dim + x + 1 === dt.d));
}

function dayMatches(n: number, startN: number, start: WallTime, rule: Rule): boolean {
  const dt = fromDayNumber(n);
  if (rule.byMonth && !rule.byMonth.includes(dt.m)) return false;

  switch (rule.freq) {
    case "DAILY": {
      if ((n - startN) % rule.interval !== 0) return false;
      if (rule.byMonthDay && !matchesMonthDay(dt, rule.byMonthDay)) return false;
      if (rule.byDay && !rule.byDay.some((b) => b.day === dt.dow)) return false;
      return true;
    }
    case "WEEKLY": {
      const weeks = (weekStart(n, rule.wkst) - weekStart(startN, rule.wkst)) / 7;
      if (weeks % rule.interval !== 0) return false;
      const days = rule.byDay && rule.byDay.length ? rule.byDay.map((b) => b.day) : [fromDayNumber(startN).dow];
      return days.includes(dt.dow);
    }
    case "MONTHLY": {
      const months = (dt.y - start.y) * 12 + (dt.m - start.m);
      if (months % rule.interval !== 0) return false;
      if (rule.byMonthDay) {
        if (!matchesMonthDay(dt, rule.byMonthDay)) return false;
        if (rule.byDay && !rule.byDay.some((b) => b.day === dt.dow)) return false;
        return true;
      }
      if (rule.byDay && rule.byDay.length) return matchesByDayInPeriod(dt, rule.byDay, "month");
      return dt.d === start.d;
    }
    case "YEARLY": {
      if ((dt.y - start.y) % rule.interval !== 0) return false;
      const byDay = rule.byDay && rule.byDay.length ? rule.byDay : undefined;
      // BYDAY on its own (no BYMONTH or BYMONTHDAY) counts weekdays across the whole year,
      // e.g. BYDAY=20MO is the 20th Monday. Otherwise the event stays in its start month
      // unless BYMONTH says which months.
      const yearWide = !!byDay && !rule.byMonth && !rule.byMonthDay;
      if (!rule.byMonth && !yearWide && dt.m !== start.m) return false;
      if (rule.byMonthDay) {
        if (!matchesMonthDay(dt, rule.byMonthDay)) return false;
        return !byDay || byDay.some((b) => b.day === dt.dow);
      }
      if (byDay) return matchesByDayInPeriod(dt, byDay, yearWide ? "year" : "month");
      return dt.d === start.d;
    }
  }
  return false;
}

// ---------- events ----------

interface RawEvent {
  uid: string;
  summary: string;
  location: string;
  status: string;
  start?: DateValue;
  end?: DateValue;
  durationMs?: number;
  rrule?: string;
  exdates: number[];
  recurrenceId?: number;
}

function eventDuration(ev: RawEvent, startMs: number): number {
  if (ev.end) {
    const endMs = wallToEpochMs(ev.end.wall, ev.end.allDay ? "local" : ev.end.zone);
    if (endMs > startMs) return endMs - startMs;
  }
  if (ev.durationMs && ev.durationMs > 0) return ev.durationMs;
  return ev.start && ev.start.allDay ? DAY_MS : 3600000;
}

export interface ExpandOptions {
  fromMs: number; // keep events that end after this
  toMs: number; // and start before this
  calendarName?: string;
  limit?: number;
}

export function parseICS(text: string, opts: ExpandOptions): CalEvent[] {
  const lines = unfold(text);
  let calendarZone: Zone = "local";
  let calendarName = opts.calendarName || "";
  const events: RawEvent[] = [];
  let current: RawEvent | null = null;
  let depth = 0; // nesting inside VEVENT (VALARM etc.)

  for (const line of lines) {
    const prop = parseLine(line);
    if (!prop) continue;
    const { name, value } = prop;

    if (name === "BEGIN") {
      if (value.toUpperCase() === "VEVENT" && !current) {
        current = { uid: "", summary: "", location: "", status: "", exdates: [] };
        depth = 0;
      } else if (current) depth++;
      continue;
    }
    if (name === "END") {
      if (current && value.toUpperCase() === "VEVENT" && depth === 0) {
        events.push(current);
        current = null;
      } else if (current) depth--;
      continue;
    }

    if (!current) {
      if (name === "X-WR-TIMEZONE") calendarZone = normalizeZone(value);
      if (name === "X-WR-CALNAME" && !opts.calendarName) calendarName = unescapeText(value);
      continue;
    }
    if (depth > 0) continue; // inside VALARM

    switch (name) {
      case "UID":
        current.uid = value.trim();
        break;
      case "SUMMARY":
        current.summary = unescapeText(value);
        break;
      case "LOCATION":
        current.location = unescapeText(value);
        break;
      case "STATUS":
        current.status = value.trim().toUpperCase();
        break;
      case "DTSTART":
        current.start = parseDateValue(prop, calendarZone) || undefined;
        break;
      case "DTEND":
        current.end = parseDateValue(prop, calendarZone) || undefined;
        break;
      case "DURATION": {
        const d = parseDurationMs(value);
        if (d !== null) current.durationMs = d;
        break;
      }
      case "RRULE":
        current.rrule = value;
        break;
      case "EXDATE":
        for (const part of value.split(",")) {
          const dv = parseDateValue({ name, params: prop.params, value: part }, calendarZone);
          if (dv) current.exdates.push(wallToEpochMs(dv.wall, dv.zone));
        }
        break;
      case "RECURRENCE-ID": {
        const dv = parseDateValue(prop, calendarZone);
        if (dv) current.recurrenceId = wallToEpochMs(dv.wall, dv.zone);
        break;
      }
    }
  }

  // Occurrences that were edited or cancelled one at a time.
  const overridden = new Map<string, Set<number>>();
  for (const ev of events) {
    if (ev.recurrenceId !== undefined && ev.uid) {
      if (!overridden.has(ev.uid)) overridden.set(ev.uid, new Set());
      overridden.get(ev.uid)!.add(ev.recurrenceId);
    }
  }

  const out: CalEvent[] = [];
  const push = (ev: RawEvent, startMs: number, durationMs: number) => {
    const endMs = startMs + durationMs;
    if (endMs <= opts.fromMs || startMs >= opts.toMs) return;
    out.push({
      title: ev.summary || "(no title)",
      loc: ev.location,
      start: Math.floor(startMs / 1000),
      end: Math.floor(endMs / 1000),
      allDay: !!ev.start?.allDay,
      cal: calendarName,
    });
  };

  for (const ev of events) {
    if (!ev.start || ev.status === "CANCELLED") continue;
    const zone = ev.start.allDay ? "local" : ev.start.zone;
    const firstMs = wallToEpochMs(ev.start.wall, zone);
    const durationMs = eventDuration(ev, firstMs);

    const rule = ev.rrule && ev.recurrenceId === undefined ? parseRule(ev.rrule, calendarZone) : null;
    if (!rule) {
      push(ev, firstMs, durationMs);
      continue;
    }

    const skip = new Set<number>(ev.exdates);
    const edits = overridden.get(ev.uid);
    if (edits) edits.forEach((t) => skip.add(t));

    const startN = dayNumber(ev.start.wall.y, ev.start.wall.m, ev.start.wall.d);
    const lastN = Math.min(
      startN + MAX_DAYS_SCANNED,
      Math.floor(opts.toMs / DAY_MS) + 2,
      rule.untilMs !== undefined ? Math.floor(rule.untilMs / DAY_MS) + 2 : Infinity
    );
    let count = 0;
    for (let n = startN; n <= lastN; n++) {
      if (!dayMatches(n, startN, ev.start.wall, rule)) continue;
      const day = fromDayNumber(n);
      const occMs = wallToEpochMs({ ...ev.start.wall, y: day.y, m: day.m, d: day.d }, zone);
      if (occMs < firstMs) continue;
      if (rule.untilMs !== undefined && occMs > rule.untilMs) break;
      count++;
      if (rule.count !== undefined && count > rule.count) break;
      if (skip.has(occMs)) continue;
      push(ev, occMs, durationMs);
    }
  }

  out.sort((a, b) => a.start - b.start || Number(b.allDay) - Number(a.allDay));
  return opts.limit ? out.slice(0, opts.limit) : out;
}
