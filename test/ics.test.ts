// Tests for server/ics.ts. Run with `npm test` (Node's built-in runner strips the types).
// Local time is pinned to New York so floating and all-day events are deterministic.
process.env.TZ = "America/New_York";

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseICS } from "../companion/ics.ts";

const cal = (body: string, header = "") =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", header, body, "END:VCALENDAR"].filter(Boolean).join("\r\n");

const ev = (lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");

const ms = (iso: string) => Date.parse(iso);
const iso = (epochS: number) => new Date(epochS * 1000).toISOString().replace(".000", "");

function expand(text: string, from: string, to: string) {
  return parseICS(text, { fromMs: ms(from), toMs: ms(to) });
}

test("weekly BYDAY keeps local wall time across the US DST change", () => {
  const text = cal(
    ev([
      "UID:standup",
      "SUMMARY:Standup",
      "DTSTART;TZID=America/New_York:20261026T090000",
      "DTEND;TZID=America/New_York:20261026T091500",
      "RRULE:FREQ=WEEKLY;BYDAY=MO,WE",
    ])
  );
  const out = expand(text, "2026-10-25T00:00:00Z", "2026-11-06T00:00:00Z");
  assert.deepEqual(
    out.map((e) => iso(e.start)),
    ["2026-10-26T13:00:00Z", "2026-10-28T13:00:00Z", "2026-11-02T14:00:00Z", "2026-11-04T14:00:00Z"]
  );
  assert.ok(out.every((e) => e.end - e.start === 15 * 60));
});

test("weekly event in another zone follows that zone's DST, not ours", () => {
  // London leaves summer time on 25 Oct 2026, a week before New York.
  const text = cal(
    ev(["UID:lon", "SUMMARY:London sync", "DTSTART;TZID=Europe/London:20261016T100000", "RRULE:FREQ=WEEKLY"])
  );
  const out = expand(text, "2026-10-15T00:00:00Z", "2026-11-01T00:00:00Z");
  assert.deepEqual(
    out.map((e) => iso(e.start)),
    ["2026-10-16T09:00:00Z", "2026-10-23T09:00:00Z", "2026-10-30T10:00:00Z"]
  );
});

test("weekly with INTERVAL=2 and WKST", () => {
  const text = cal(
    ev(["UID:bi", "SUMMARY:Biweekly", "DTSTART:20260105T150000Z", "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;WKST=SU"])
  );
  const out = expand(text, "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z");
  assert.deepEqual(
    out.map((e) => iso(e.start).slice(0, 10)),
    ["2026-01-05", "2026-01-09", "2026-01-19", "2026-01-23"]
  );
});

test("monthly on the 2nd Tuesday", () => {
  const text = cal(
    ev(["UID:m2", "SUMMARY:Board", "DTSTART;TZID=America/New_York:20260113T180000", "RRULE:FREQ=MONTHLY;BYDAY=2TU"])
  );
  const out = expand(text, "2026-01-01T00:00:00Z", "2026-06-01T00:00:00Z");
  assert.deepEqual(
    out.map((e) => iso(e.start)),
    [
      "2026-01-13T23:00:00Z",
      "2026-02-10T23:00:00Z",
      "2026-03-10T22:00:00Z", // DST started 8 Mar
      "2026-04-14T22:00:00Z",
      "2026-05-12T22:00:00Z",
    ]
  );
});

test("monthly on the last Friday", () => {
  const text = cal(ev(["UID:lf", "SUMMARY:Payday", "DTSTART:20260130T170000Z", "RRULE:FREQ=MONTHLY;BYDAY=-1FR"]));
  const out = expand(text, "2026-01-01T00:00:00Z", "2026-05-01T00:00:00Z");
  assert.deepEqual(
    out.map((e) => iso(e.start).slice(0, 10)),
    ["2026-01-30", "2026-02-27", "2026-03-27", "2026-04-24"]
  );
});

test("monthly BYMONTHDAY=-1 is the last day of each month", () => {
  const text = cal(ev(["UID:eom", "SUMMARY:Invoice", "DTSTART:20260131T120000Z", "RRULE:FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=4"]));
  const out = expand(text, "2026-01-01T00:00:00Z", "2027-01-01T00:00:00Z");
  assert.deepEqual(
    out.map((e) => iso(e.start).slice(0, 10)),
    ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]
  );
});

test("COUNT stops the series", () => {
  const text = cal(ev(["UID:c", "SUMMARY:Three", "DTSTART:20260101T100000Z", "RRULE:FREQ=DAILY;COUNT=3"]));
  const out = expand(text, "2025-12-01T00:00:00Z", "2026-12-31T00:00:00Z");
  assert.equal(out.length, 3);
  assert.equal(iso(out[2].start), "2026-01-03T10:00:00Z");
});

test("COUNT still counts occurrences removed by EXDATE", () => {
  const text = cal(
    ev([
      "UID:ce",
      "SUMMARY:Five minus one",
      "DTSTART:20260101T100000Z",
      "RRULE:FREQ=DAILY;COUNT=5",
      "EXDATE:20260103T100000Z",
    ])
  );
  const out = expand(text, "2025-12-01T00:00:00Z", "2026-12-31T00:00:00Z");
  assert.deepEqual(
    out.map((e) => iso(e.start).slice(0, 10)),
    ["2026-01-01", "2026-01-02", "2026-01-04", "2026-01-05"]
  );
});

test("COUNT counts from DTSTART even when the window starts later", () => {
  const text = cal(ev(["UID:cw", "SUMMARY:Old", "DTSTART:20260101T100000Z", "RRULE:FREQ=DAILY;COUNT=10"]));
  const out = expand(text, "2026-01-08T00:00:00Z", "2026-02-01T00:00:00Z");
  assert.deepEqual(
    out.map((e) => iso(e.start).slice(0, 10)),
    ["2026-01-08", "2026-01-09", "2026-01-10"]
  );
});

test("UNTIL in UTC is inclusive", () => {
  const text = cal(ev(["UID:u", "SUMMARY:Until", "DTSTART:20260101T100000Z", "RRULE:FREQ=DAILY;UNTIL=20260104T100000Z"]));
  const out = expand(text, "2025-12-01T00:00:00Z", "2026-12-31T00:00:00Z");
  assert.equal(out.length, 4);
  assert.equal(iso(out[3].start), "2026-01-04T10:00:00Z");
});

test("date-only UNTIL includes that whole local day", () => {
  const text = cal(
    ev(["UID:ud", "SUMMARY:Evening", "DTSTART;TZID=America/New_York:20260101T200000", "RRULE:FREQ=DAILY;UNTIL=20260103"])
  );
  const out = expand(text, "2025-12-01T00:00:00Z", "2026-12-31T00:00:00Z");
  assert.equal(out.length, 3);
});

test("EXDATE with TZID removes that occurrence", () => {
  const text = cal(
    ev([
      "UID:ex",
      "SUMMARY:Gym",
      "DTSTART;TZID=America/New_York:20260105T070000",
      "RRULE:FREQ=WEEKLY;BYDAY=MO,TH",
      "EXDATE;TZID=America/New_York:20260108T070000,20260112T070000",
    ])
  );
  const out = expand(text, "2026-01-01T00:00:00Z", "2026-01-20T00:00:00Z");
  assert.deepEqual(
    out.map((e) => iso(e.start).slice(0, 10)),
    ["2026-01-05", "2026-01-15", "2026-01-19"]
  );
});

test("an edited occurrence replaces the original one", () => {
  const text = cal(
    [
      ev([
        "UID:1on1@example.com",
        "SUMMARY:1:1",
        "DTSTART;TZID=America/New_York:20260106T100000",
        "DTEND;TZID=America/New_York:20260106T103000",
        "RRULE:FREQ=WEEKLY",
      ]),
      ev([
        "UID:1on1@example.com",
        "RECURRENCE-ID;TZID=America/New_York:20260113T100000",
        "SUMMARY:1:1 (moved)",
        "DTSTART;TZID=America/New_York:20260114T150000",
        "DTEND;TZID=America/New_York:20260114T153000",
      ]),
    ].join("\r\n")
  );
  const out = expand(text, "2026-01-05T00:00:00Z", "2026-01-25T00:00:00Z");
  assert.deepEqual(
    out.map((e) => [iso(e.start), e.title]),
    [
      ["2026-01-06T15:00:00Z", "1:1"],
      ["2026-01-14T20:00:00Z", "1:1 (moved)"],
      ["2026-01-20T15:00:00Z", "1:1"],
    ]
  );
});

test("a cancelled occurrence and a cancelled event are dropped", () => {
  const text = cal(
    [
      ev(["UID:r", "SUMMARY:Daily", "DTSTART:20260101T100000Z", "RRULE:FREQ=DAILY;COUNT=3"]),
      ev(["UID:r", "RECURRENCE-ID:20260102T100000Z", "STATUS:CANCELLED", "SUMMARY:Daily", "DTSTART:20260102T100000Z"]),
      ev(["UID:gone", "SUMMARY:Gone", "STATUS:CANCELLED", "DTSTART:20260101T120000Z"]),
    ].join("\r\n")
  );
  const out = expand(text, "2025-12-01T00:00:00Z", "2026-12-31T00:00:00Z");
  assert.deepEqual(
    out.map((e) => iso(e.start).slice(0, 10)),
    ["2026-01-01", "2026-01-03"]
  );
});

test("Windows zone names from Outlook are understood", () => {
  const text = cal(
    ev(["UID:w", "SUMMARY:Outlook", 'DTSTART;TZID="Pacific Standard Time":20260701T090000'])
  );
  const out = expand(text, "2026-06-01T00:00:00Z", "2026-08-01T00:00:00Z");
  assert.equal(iso(out[0].start), "2026-07-01T16:00:00Z");
});

test("X-WR-TIMEZONE applies to floating times", () => {
  const text = cal(ev(["UID:f", "SUMMARY:Floating", "DTSTART:20260701T090000"]), "X-WR-TIMEZONE:Asia/Tokyo");
  const out = expand(text, "2026-06-01T00:00:00Z", "2026-08-01T00:00:00Z");
  assert.equal(iso(out[0].start), "2026-07-01T00:00:00Z");
});

test("all-day events cover the local day", () => {
  const text = cal(
    ev(["UID:ad", "SUMMARY:Holiday", "DTSTART;VALUE=DATE:20260704", "DTEND;VALUE=DATE:20260705"])
  );
  const out = expand(text, "2026-07-01T00:00:00Z", "2026-07-10T00:00:00Z");
  assert.equal(out.length, 1);
  assert.equal(out[0].allDay, true);
  assert.equal(new Date(out[0].start * 1000).getHours(), 0);
  assert.equal(out[0].end - out[0].start, 86400);
});

test("yearly: a birthday, and Thanksgiving with BYMONTH and BYDAY", () => {
  const text = cal(
    [
      ev(["UID:b", "SUMMARY:Birthday", "DTSTART;VALUE=DATE:20200315", "RRULE:FREQ=YEARLY"]),
      ev(["UID:t", "SUMMARY:Thanksgiving", "DTSTART;VALUE=DATE:20221124", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=4TH"]),
    ].join("\r\n")
  );
  const out = expand(text, "2026-01-01T00:00:00Z", "2028-01-01T00:00:00Z");
  const local = (s: number) => {
    const d = new Date(s * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  assert.deepEqual(
    out.map((e) => [local(e.start), e.title]),
    [
      ["2026-03-15", "Birthday"],
      ["2026-11-26", "Thanksgiving"],
      ["2027-03-15", "Birthday"],
      ["2027-11-25", "Thanksgiving"],
    ]
  );
});

test("folded lines, escapes, alarms and calendar name", () => {
  const text = cal(
    [
      "BEGIN:VEVENT",
      "UID:fold",
      "SUMMARY:Long title that is fol",
      " ded\\, with a comma",
      "LOCATION:Room 1\\; HQ",
      "DTSTART:20260701T150000Z",
      "BEGIN:VALARM",
      "SUMMARY:Alarm text",
      "TRIGGER:-PT10M",
      "END:VALARM",
      "END:VEVENT",
    ].join("\r\n"),
    "X-WR-CALNAME:Work"
  );
  const out = expand(text, "2026-06-01T00:00:00Z", "2026-08-01T00:00:00Z");
  assert.equal(out[0].title, "Long title that is folded, with a comma");
  assert.equal(out[0].loc, "Room 1; HQ");
  assert.equal(out[0].cal, "Work");
  assert.equal(out[0].end - out[0].start, 3600);
});

test("window bounds: keeps events in progress, drops ones outside", () => {
  const text = cal(
    [
      ev(["UID:a", "SUMMARY:Before", "DTSTART:20260101T080000Z", "DTEND:20260101T090000Z"]),
      ev(["UID:b", "SUMMARY:Ongoing", "DTSTART:20260101T093000Z", "DTEND:20260101T110000Z"]),
      ev(["UID:c", "SUMMARY:After", "DTSTART:20260102T100000Z", "DURATION:PT30M"]),
    ].join("\r\n")
  );
  const out = expand(text, "2026-01-01T10:00:00Z", "2026-01-02T00:00:00Z");
  assert.deepEqual(out.map((e) => e.title), ["Ongoing"]);
});
