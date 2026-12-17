process.env.TZ = "America/New_York";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseUsageLine, summarize, readLimits, modelFamily, UsageTracker, type UsageEntry } from "../companion/claude.ts";
import { parseShortcut, commandFor, expandEnv } from "../companion/shortcuts.ts";
import { mergeConfig, calendarUrls, isNight, DEFAULTS } from "../companion/config.ts";
import { parseVdf } from "../companion/steam.ts";
import { streaks } from "../companion/github.ts";
import { jitterOf } from "../companion/network.ts";
import { readAlerts } from "../companion/alerts.ts";
import { appName, splitArtist } from "../companion/winhelper.ts";
import { tzOffsets } from "../companion/time.ts";
import { fpsStats } from "../companion/fps.ts";
import { parseNvidiaSmi } from "../companion/stats.ts";
import { parseLatLon, toWeatherData } from "../companion/weather.ts";

const line = (o: Record<string, unknown>) => JSON.stringify(o);
const assistant = (id: string, req: string, ts: string, usage: Record<string, number>, model = "claude-opus-5-5") =>
  line({ type: "assistant", requestId: req, timestamp: ts, message: { id, model, content: [{ type: "text", text: "secret" }], usage } });

test("parseUsageLine keeps only counts, model and time", () => {
  const hit = parseUsageLine(
    assistant("msg_1", "req_1", "2026-12-10T15:00:00Z", {
      input_tokens: 10,
      output_tokens: 20,
      cache_creation_input_tokens: 300,
      cache_read_input_tokens: 4000,
    })
  );
  assert.ok(hit);
  assert.equal(hit.key, "msg_1:req_1");
  assert.deepEqual(hit.entry, { ts: Date.parse("2026-12-10T15:00:00Z"), tokens: 4330, output: 20, model: "claude-opus-5-5" });
  assert.equal(JSON.stringify(hit).includes("secret"), false);
  assert.equal(parseUsageLine(line({ type: "user", message: { content: "assistant usage" } })), null);
  assert.equal(parseUsageLine("not json \"assistant\" \"usage\""), null);
});

test("model families", () => {
  assert.equal(modelFamily("claude-fable-5-2"), "Fable");
  assert.equal(modelFamily("claude-opus-5-5"), "Opus");
  assert.equal(modelFamily("claude-sonnet-4-5-20250929"), "Sonnet");
  assert.equal(modelFamily("claude-haiku-5-5"), "Haiku");
  assert.equal(modelFamily("gpt-x"), "Other");
});

test("summarize: today, 7 days, top models and the 5-hour block", () => {
  const now = Date.parse("2026-12-10T20:30:00Z"); // 3:30 PM New York
  const e = (iso: string, tokens: number, model = "claude-opus-5-5"): UsageEntry => ({ ts: Date.parse(iso), tokens, output: tokens / 10, model });
  const entries = [
    e("2026-12-04T15:00:00Z", 7), // 6 days ago
    e("2026-12-09T23:00:00Z", 100), // yesterday 6 PM local
    e("2026-12-10T06:10:00Z", 1000, "claude-sonnet-4-5"), // today 1:10 AM local, old block
    e("2026-12-10T17:45:00Z", 2000), // block starts 17:00Z
    e("2026-12-10T20:00:00Z", 3000, "claude-haiku-5-5"),
  ];
  const s = summarize(entries, now);
  assert.equal(s.today.tokens, 6000);
  assert.equal(s.today.messages, 3);
  assert.deepEqual(s.days, [7, 0, 0, 0, 0, 100, 6000]);
  assert.deepEqual(s.models.map((m) => m.name), ["Haiku", "Opus", "Sonnet"]);
  assert.equal(s.block.active, true);
  assert.equal(s.block.start, Date.parse("2026-12-10T17:00:00Z") / 1000);
  assert.equal(s.block.reset, Date.parse("2026-12-10T22:00:00Z") / 1000);
  assert.equal(s.block.tokens, 5000);
  assert.equal(s.block.messages, 2);
  assert.equal(s.lastActive, Date.parse("2026-12-10T20:00:00Z") / 1000);
});

test("summarize: block ends five hours after it started", () => {
  const entries: UsageEntry[] = [{ ts: Date.parse("2026-12-10T10:20:00Z"), tokens: 5, output: 1, model: "opus" }];
  assert.equal(summarize(entries, Date.parse("2026-12-10T14:59:00Z")).block.active, true);
  assert.equal(summarize(entries, Date.parse("2026-12-10T15:00:00Z")).block.active, false);
});

test("readLimits drops windows that already reset", () => {
  const now = Date.parse("2026-12-10T20:00:00Z");
  const raw = JSON.stringify({
    five_hour: { used_percentage: 42.5, resets_at: now / 1000 + 3600 },
    seven_day: { used_percentage: 12, resets_at: now / 1000 - 1 },
    updated: now / 1000,
  });
  const l = readLimits(raw, now);
  assert.deepEqual(l.fiveHour, { pct: 42.5, reset: now / 1000 + 3600 });
  assert.equal(l.sevenDay, undefined);
  assert.deepEqual(readLimits("garbage", now), {});
  assert.deepEqual(readLimits(null, now), {});
});

test("UsageTracker reads incrementally, dedupes and handles partial lines", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidecar-claude-"));
  const proj = path.join(dir, "proj-a");
  fs.mkdirSync(proj);
  const file = path.join(proj, "s1.jsonl");
  const now = Date.parse("2026-12-10T20:30:00Z");
  const u = { input_tokens: 1, output_tokens: 9, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  fs.writeFileSync(file, assistant("m1", "r1", "2026-12-10T20:00:00Z", u) + "\n" + assistant("m1", "r1", "2026-12-10T20:00:00Z", u) + "\n");
  const t = new UsageTracker(dir);
  let d = await t.refresh(now);
  assert.equal(d.found, true);
  assert.equal(d.today.messages, 1);
  assert.equal(d.today.tokens, 10);

  // Half a line, then the rest.
  const next = assistant("m2", "r2", "2026-12-10T20:10:00Z", u);
  fs.appendFileSync(file, next.slice(0, 40));
  d = await t.refresh(now);
  assert.equal(d.today.messages, 1);
  fs.appendFileSync(file, next.slice(40) + "\n");
  d = await t.refresh(now);
  assert.equal(d.today.messages, 2);
  assert.equal(d.today.tokens, 20);

  // Nested folders (subagents) are found too.
  fs.mkdirSync(path.join(proj, "s1", "subagents"), { recursive: true });
  fs.writeFileSync(path.join(proj, "s1", "subagents", "a.jsonl"), assistant("m3", "r3", "2026-12-10T20:20:00Z", u) + "\n");
  d = await t.refresh(now);
  assert.equal(d.today.messages, 3);

  const missing = await new UsageTracker(path.join(dir, "nope")).refresh(now);
  assert.equal(missing.found, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("shortcut parsing", () => {
  assert.deepEqual(parseShortcut("Lock | lock"), { label: "Lock", kind: "lock", arg: "" });
  assert.deepEqual(parseShortcut("Vol + | volup"), { label: "Vol +", kind: "volup", arg: "" });
  assert.deepEqual(parseShortcut("Docs | open %USERPROFILE%\\Documents"), { label: "Docs", kind: "open", arg: "%USERPROFILE%\\Documents" });
  assert.deepEqual(parseShortcut('Site | open "https://example.com"'), { label: "Site", kind: "open", arg: "https://example.com" });
  assert.deepEqual(parseShortcut("Calc | calc.exe"), { label: "Calc", kind: "run", arg: "calc.exe" });
  assert.deepEqual(parseShortcut("mute"), { label: "mute", kind: "mute", arg: "" });
  assert.deepEqual(parseShortcut("Mic | micmute"), { label: "Mic", kind: "micmute", arg: "" });
  assert.equal(parseShortcut("   "), null);
  assert.equal(parseShortcut("Empty |"), null);
  assert.equal(parseShortcut("Mute it | mute now")!.kind, "run"); // only the exact keyword is a media key
});

test("shortcut commands", () => {
  assert.deepEqual(commandFor({ label: "", kind: "lock", arg: "" }), ["rundll32.exe", ["user32.dll,LockWorkStation"], false]);
  const [ps, args] = commandFor({ label: "", kind: "playpause", arg: "" });
  assert.equal(ps, "powershell.exe");
  assert.match(args[args.length - 1], /\[char\]179/);
  const [cmd, cargs, verbatim] = commandFor({ label: "", kind: "open", arg: "%SIDECAR_T%\\x" });
  assert.equal(cmd, "explorer.exe"); // opens as the user, not as admin
  assert.equal(verbatim, false);
  assert.match(cargs[0], /\\x$/);
  assert.equal(expandEnv("%Foo%\\a %MISSING%", { FOO: "C:\\f" }), "C:\\f\\a %MISSING%");
});

test("config merge: partial updates, validation, defaults untouched", () => {
  let c = mergeConfig(DEFAULTS, { city: " Chicago ", units: "metric", statsInterval: 99, brightness: 999, port: "abc" });
  assert.equal(c.city, "Chicago");
  assert.equal(c.units, "metric");
  assert.equal(c.statsInterval, 10);
  assert.equal(c.brightness, 255);
  assert.equal(c.port, DEFAULTS.port);
  const shortcuts = DEFAULTS.shortcuts.slice();
  shortcuts[2] = " X | calc ";
  c = mergeConfig(c, { clock24: true, shortcuts, presets: ["pc", "steam", "media", "home"] });
  assert.equal(c.city, "Chicago"); // untouched by a partial update
  assert.equal(c.clock24, true);
  assert.equal(c.shortcuts[2], "X | calc");
  assert.deepEqual(c.presets, ["pc", "steam", "media", "home"]);
  assert.deepEqual(mergeConfig(c, { presets: ["pc", "nope", "media", "home"] }).presets, c.presets); // invalid list ignored
  assert.equal(DEFAULTS.shortcuts[2], "Speaker | mute"); // defaults not mutated
  assert.deepEqual(calendarUrls("webcal://a.example/x.ics  https://b.example/y.ics junk"), [
    "https://a.example/x.ics",
    "https://b.example/y.ics",
  ]);
});

test("night hours wrap past midnight", () => {
  const c = { ...DEFAULTS, nightStart: 23, nightEnd: 7 };
  const at = (h: number) => new Date(2026, 11, 10, h, 30);
  assert.equal(isNight(c, at(23)), true);
  assert.equal(isNight(c, at(3)), true);
  assert.equal(isNight(c, at(7)), false);
  assert.equal(isNight(c, at(15)), false);
  assert.equal(isNight({ ...c, nightStart: 1, nightEnd: 5 }, at(2)), true);
});

test("nvidia-smi and lat,lon parsing", () => {
  assert.deepEqual(parseNvidiaSmi("NVIDIA GeForce RTX 5080, 2, 30.30, 1824, 16303, 16.78\r\n"), {
    name: "RTX 5080",
    util: 2,
    temp: 30.3,
    vramUsed: 1824 / 1024,
    vramTotal: 16303 / 1024,
    power: 16.78,
  });
  assert.equal(parseNvidiaSmi(""), undefined);
  assert.deepEqual(parseLatLon("41.88, -87.63"), { lat: 41.88, lon: -87.63, name: "41.88, -87.63" });
  assert.equal(parseLatLon("Chicago"), null);
});

test("weather mapping keeps the current hour and 24 hours", () => {
  const now = Date.parse("2026-12-10T20:30:00Z");
  const base = Date.parse("2026-12-10T00:00:00Z") / 1000;
  const time = Array.from({ length: 48 }, (_, i) => base + i * 3600);
  const w = toWeatherData(
    {
      current: { temperature_2m: 40, apparent_temperature: 35, relative_humidity_2m: 60, weather_code: 3, is_day: 1, wind_speed_10m: 8 },
      hourly: { time, temperature_2m: time.map((_, i) => i), weather_code: time.map(() => 1), precipitation_probability: time.map(() => 10) },
      daily: { time: [base], temperature_2m_max: [45], temperature_2m_min: [30], weather_code: [61], precipitation_probability_max: [80] },
    },
    "Chicago",
    "imperial",
    now
  );
  assert.equal(w.hourly.length, 24);
  assert.equal(w.hourly[0].temp, 20); // the 20:00 hour
  assert.equal(w.daily[0].hi, 45);
  assert.equal(w.now.isDay, true);
});

test("steam VDF parsing", () => {
  const v = parseVdf(`"UserLocalConfigStore" { "Software" { "Valve" { "Steam" { "apps" { "570" { "LastPlayed" "1796964754" "Playtime" "250332" } "7" { "cloud" { "x" "y" } } } } } } }`);
  const apps = (v as any).UserLocalConfigStore.Software.Valve.Steam.apps;
  assert.equal(apps["570"].LastPlayed, "1796964754");
  assert.equal(apps["7"].cloud.x, "y");
  assert.equal((parseVdf('"a" { "path" "C:\\Steam" }') as any).a.path, "C:\Steam");
});

test("github streaks allow an empty today", () => {
  assert.deepEqual(streaks([1, 0, 2, 3, 4, 0]), { current: 3, longest: 3 });
  assert.deepEqual(streaks([1, 1, 0, 1]), { current: 1, longest: 2 });
  assert.deepEqual(streaks([0, 0]), { current: 0, longest: 0 });
});

test("network jitter ignores failed probes", () => {
  assert.equal(jitterOf([10, 20, null, 15]), 7.5);
  assert.equal(jitterOf([null, 5]), null);
});

test("claude alerts: recent ones only, newest first", () => {
  const now = 1_800_000_000;
  const raw = JSON.stringify({
    alerts: {
      a: { kind: "input", message: "waiting", project: "x", at: now - 60 },
      b: { kind: "permission", message: "Bash?", project: "y", at: now - 10 },
      c: { kind: "permission", message: "old", project: "z", at: now - 3600 },
    },
  });
  assert.deepEqual(readAlerts(raw, now).map((a) => a.project), ["y", "x"]);
  assert.deepEqual(readAlerts("nope", now), []);
});

test("media app names and Apple Music artist split", () => {
  assert.equal(appName("AppleInc.AppleMusicWin_nzyj5cx40ttqa!App"), "Apple Music");
  assert.equal(appName("Spotify.exe"), "Spotify");
  assert.deepEqual(splitArtist("Above & Beyond — Group Therapy", ""), { artist: "Above & Beyond", album: "Group Therapy" });
  assert.deepEqual(splitArtist("Daft Punk", "Discovery"), { artist: "Daft Punk", album: "Discovery" });
});

test("time zone offsets cover a DST change", () => {
  process.env.TZ = "America/New_York";
  const tz = tzOffsets(Date.parse("2026-10-30T12:00:00Z"));
  assert.equal(tz[0][0], 0);
  assert.equal(tz[0][1], -240);
  assert.equal(tz[1][1], -300);
  assert.equal(new Date(tz[1][0]).toISOString(), "2026-11-01T06:00:00.000Z");
});

test("fps average and 1% low", () => {
  const frames = Array(99).fill(10).concat([50]); // 99 frames at 100 fps, one 50 ms hitch
  const s = fpsStats(frames)!;
  assert.equal(Math.round(s.avg), 96);
  assert.equal(s.low1, 20);
  assert.equal(fpsStats([10, 10]), null);
});

test("parseDevices finds the Car Thing, even without a serial", async () => {
  const { parseDevices } = await import("../companion/adb.ts");
  assert.deepEqual(parseDevices("List of devices attached\n8550RO82Q11P           device product:spotify-car-thing model:Car_Thing device:evt transport_id:3\n"), { serial: "8550RO82Q11P", transportId: "3" });
  assert.deepEqual(parseDevices("List of devices attached\n(no serial number)     device product:spotify-car-thing model:Car_Thing device:evt transport_id:1\n"), { serial: "(no serial number)", transportId: "1" });
  assert.equal(parseDevices("List of devices attached\nABC unauthorized usb:1\n"), null);
  // A tablet alongside, listed first: still the Car Thing. A tablet alone: nothing.
  const tab = "TAB123                 device product:tablet model:onn_tablet device:tb transport_id:7\n";
  assert.deepEqual(parseDevices("List of devices attached\n" + tab + "8550RO82Q11P           device product:spotify-car-thing model:Car_Thing device:evt transport_id:9\n"), { serial: "8550RO82Q11P", transportId: "9" });
  assert.equal(parseDevices("List of devices attached\n" + tab), null);
  assert.equal(parseDevices("List of devices attached\n\n"), null);
});
