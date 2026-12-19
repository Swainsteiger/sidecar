// Sidecar companion: runs on the PC (node companion/main.ts), serves the Car Thing screen and streams
// live data to it over Server-Sent Events. Listens on 127.0.0.1 only; the Car Thing reaches it
// through `adb reverse` over USB.

import http from "node:http";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Action, ActionResult, ConfigData, PageId, Payloads, ShortcutTile } from "../shared/types.ts";
import { DEFAULTS, PAGE_IDS, calendarUrls, configFile, dataDir, isNight, loadConfig, mergeConfig, saveConfig, type Config } from "./config.ts";
import { primeStats, sampleStats } from "./stats.ts";
import { fetchWeather } from "./weather.ts";
import { fetchCalendars } from "./calendar.ts";
import { UsageTracker } from "./claude.ts";
import { alertsFile, loadAlerts } from "./alerts.ts";
import { parseShortcut, runShortcut, type Shortcut } from "./shortcuts.ts";
import { WinHelper, startAppleMusic } from "./winhelper.ts";
import { NetworkMonitor } from "./network.ts";
import { SteamWatcher, launchGame, steamCover } from "./steam.ts";
import { fetchGithub } from "./github.ts";
import { GameMonitor } from "./game.ts";
import { DeviceLink, connectSetup, installLoader, installWatchdog, setBrightness } from "./adb.ts";
import { tzOffsets } from "./time.ts";
import { DiscordLink, REDIRECT_URI } from "./discord.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const UI_DIR = path.join(ROOT, "dist", "ui");
const LOADER = path.join(ROOT, "device", "loader.html");
const WATCHDOG = path.join(ROOT, "device", "adbd-watchdog.sh");

// Timestamps on log lines (the log is the main tool for working out what the Car Thing did when).
for (const k of ["log", "warn", "error"] as const) {
  const orig = console[k].bind(console);
  console[k] = (...a: unknown[]) => {
    const d = new Date();
    const t = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
    orig(t, ...a);
  };
}
const SETTINGS_PAGE = path.join(ROOT, "companion", "settings.html");

let cfg: Config = loadConfig();
// Configs saved before the brightness tiles existed: add them to the first two empty slots.
if (fs.existsSync(configFile()) && !cfg.shortcuts.some((s) => /\|\s*bright(up|down)\s*$/i.test(s))) {
  const sc = cfg.shortcuts.slice();
  const free = sc.map((s, i) => (s.trim() ? -1 : i)).filter((i) => i >= 0);
  if (free.length >= 2) {
    sc[free[0]] = "Brighter | brightup";
    sc[free[1]] = "Dimmer | brightdown";
    cfg = mergeConfig(cfg, { shortcuts: sc });
    saveConfig(cfg);
  }
}
if (!fs.existsSync(configFile())) saveConfig(cfg);
let shortcuts: (Shortcut | null)[] = cfg.shortcuts.map(parseShortcut);

const state: Partial<Payloads> = {};
const clients = new Set<http.ServerResponse>();
let lastClientAt = Date.now(); // last moment a screen was connected to /events

function push<K extends keyof Payloads>(type: K, payload: Payloads[K]) {
  state[type] = payload;
  const msg = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) res.write(msg);
}

// ---------- config ----------

function pagesFor(c: Config): PageId[] {
  return PAGE_IDS.filter((p) => {
    if ((c.hiddenPages || []).includes(p)) return false;
    if (p === "github") return !!(c.githubUser && c.githubToken);
    if (p === "steam") return state.steam ? state.steam.found : true;
    return true;
  });
}

function configPayload(): ConfigData {
  return {
    clock24: cfg.clock24,
    units: cfg.units,
    pages: pagesFor(cfg),
    presets: cfg.presets,
    brightness: Math.round(((isNight(cfg) ? cfg.nightBrightness : cfg.brightness) / 255) * 100),
    night: isNight(cfg),
    build: (() => {
      try {
        return fs.statSync(path.join(UI_DIR, "index.html")).mtimeMs;
      } catch {
        return 0;
      }
    })(),
    serverNow: Date.now(),
    tz: tzOffsets(),
  };
}

function tilesPayload(): ShortcutTile[] {
  return shortcuts.map((s) => (s ? { label: s.label, kind: s.kind } : { label: "", kind: "run" as const }));
}

function applyConfig(next: Config) {
  const prev = cfg;
  cfg = next;
  shortcuts = cfg.shortcuts.map(parseShortcut);
  if (prev.city !== cfg.city || prev.units !== cfg.units) due.weather = 0;
  if (prev.calendars !== cfg.calendars || prev.calendarDays !== cfg.calendarDays) due.calendar = 0;
  if (prev.githubUser !== cfg.githubUser || prev.githubToken !== cfg.githubToken) due.github = 0;
  if (prev.steamPath !== cfg.steamPath) steam = new SteamWatcher(cfg.steamPath);
  discord.configure(cfg.discordClientId, cfg.discordSecret);
  push("config", configPayload());
  push("shortcuts", tilesPayload());
  void applyBrightness(true);
}

// When the screen code is rebuilt, tell the Car Thing at once (it reloads on a new build number).
let uiWatchTimer: NodeJS.Timeout | undefined;
try {
  fs.watch(UI_DIR, (_e, name) => {
    if (name !== "index.html") return;
    clearTimeout(uiWatchTimer);
    uiWatchTimer = setTimeout(() => push("config", configPayload()), 1500);
  });
} catch {
  // dist/ui may not exist yet
}

// Pick up hand edits of config.json too.
let configWatchTimer: NodeJS.Timeout | undefined;
try {
  fs.watch(path.dirname(configFile()), (_e, name) => {
    if (name !== path.basename(configFile())) return;
    clearTimeout(configWatchTimer);
    configWatchTimer = setTimeout(() => {
      const fresh = loadConfig();
      if (JSON.stringify(fresh) !== JSON.stringify(cfg)) applyConfig(fresh);
    }, 300);
  });
} catch {
  // watching is a nicety
}

// ---------- data sources ----------

const usage = new UsageTracker();
const helper = new WinHelper();
const network = new NetworkMonitor();
let steam = new SteamWatcher(cfg.steamPath);
const game = new GameMonitor();
const discord = new DiscordLink();
discord.on("change", () => push("discord", discord.snapshot()));
discord.configure(cfg.discordClientId, cfg.discordSecret);

// Discord avatars come from Discord's CDN through the PC (the Car Thing has no internet).
// Only people currently on screen, so this can't be used to fetch anything else.
const avatarCache = new Map<string, Buffer>();
async function discordAvatar(userId: string): Promise<Buffer | null> {
  const hash = discord.avatarFor(userId);
  if (!hash || !/^[a-z0-9_]+$/i.test(hash)) return null;
  const key = `${userId}/${hash}`;
  const hit = avatarCache.get(key);
  if (hit) return hit;
  try {
    const r = await fetch(`https://cdn.discordapp.com/avatars/${userId}/${hash}.png?size=64`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    avatarCache.set(key, buf);
    if (avatarCache.size > 200) avatarCache.delete(avatarCache.keys().next().value as string);
    return buf;
  } catch {
    return null;
  }
}

const due = { stats: 0, weather: 0, calendar: 0, claude: 0, network: 0, steam: 0, game: 0, github: 0, config: 0 };
const busy: Record<string, boolean> = {};
let weatherError: string | undefined;

async function guarded(name: string, fn: () => Promise<void>) {
  if (busy[name]) return;
  busy[name] = true;
  try {
    await fn();
  } catch (err) {
    console.warn(`[${name}]`, err instanceof Error ? err.message : err);
  } finally {
    busy[name] = false;
  }
}

const refreshers: Record<keyof typeof due, () => Promise<void>> = {
  async stats() {
    due.stats = Date.now() + cfg.statsInterval * 1000 - 50;
    push("stats", await sampleStats());
  },
  async weather() {
    if (!cfg.city) {
      due.weather = Date.now() + 60_000;
      push("weather", null);
      return;
    }
    try {
      const w = await fetchWeather(cfg.city, cfg.units);
      weatherError = undefined;
      due.weather = Date.now() + 15 * 60_000;
      push("weather", w);
    } catch (err) {
      weatherError = err instanceof Error ? err.message : String(err);
      due.weather = Date.now() + 2 * 60_000;
      const last = state.weather;
      push(
        "weather",
        last
          ? { ...last, error: weatherError }
          : { place: cfg.city, units: cfg.units, now: { temp: 0, feels: 0, code: -1, isDay: true, wind: 0, humidity: 0 }, hourly: [], daily: [], error: weatherError, at: Date.now() }
      );
    }
  },
  async calendar() {
    const c = await fetchCalendars(calendarUrls(cfg.calendars), cfg.calendarDays);
    due.calendar = Date.now() + (c.error ? 2 : 10) * 60_000;
    if (c.error) console.warn("[calendar]", c.error); // positions only, never URLs
    push("calendar", c);
  },
  async claude() {
    due.claude = Date.now() + 10_000;
    push("claude", await usage.refresh());
  },
  async network() {
    due.network = Date.now() + 2000;
    await network.probeOnce();
    push("network", network.snapshot());
  },
  async steam() {
    due.steam = Date.now() + 10_000;
    const s = await steam.refresh();
    const hadSteam = state.steam ? state.steam.found : null;
    push("steam", s);
    if (hadSteam !== s.found) push("config", configPayload());
    if (!!s.playing !== !!state.game) due.game = 0;
  },
  async game() {
    const dir = steam.playingDir();
    due.game = Date.now() + (dir ? 3000 : 10_000);
    const g = await game.refresh(dir);
    if (g || state.game) push("game", g);
  },
  async github() {
    due.github = Date.now() + 15 * 60_000;
    const g = await fetchGithub(cfg.githubUser, cfg.githubToken);
    if (g.error) {
      console.warn("[github]", g.error);
      due.github = Date.now() + 5 * 60_000;
    }
    push("github", g);
  },
  async config() {
    due.config = Date.now() + 60_000; // keeps the Car Thing clock in step
    push("config", configPayload());
  },
};

// Poll only while a screen is connected; the Windows helper keeps running for instant buttons.
function tick() {
  if (!clients.size) return;
  const now = Date.now();
  for (const k of Object.keys(due) as (keyof typeof due)[]) {
    if (now >= due[k]) void guarded(k, refreshers[k]);
  }
}

helper.on("state", () => {
  if (helper.net) network.addBytes(helper.net);
  if (!clients.size) return;
  push("media", helper.media ? { ...helper.media, at: Date.now() } : null);
  push("audio", { ...helper.audio });
});
helper.on("audio", () => push("audio", { ...helper.audio }));

let lastAlerts = "";
function checkAlerts() {
  const a = loadAlerts();
  const key = JSON.stringify(a);
  if (key !== lastAlerts) {
    lastAlerts = key;
    push("alerts", a);
  }
}
try {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.watch(dataDir(), (_e, name) => {
    if (name === path.basename(alertsFile())) checkAlerts();
    if (name === "claude_status.json") due.claude = 0;
  });
} catch {
  // fall back to the 2 s poll below
}

// ---------- actions from the Car Thing ----------

const MEDIA_KINDS = new Set(["playpause", "next", "prev", "volup", "voldown", "micmute", "mute", "shuffle", "musicup", "musicdown"]);

async function helperCommand(cmd: string): Promise<ActionResult> {
  const r = await helper.command(cmd);
  if (!r.ok) return { ok: false, error: r.error || "failed" };
  if (cmd === "micmute") return { ok: true, message: r.micMuted ? "Mic muted" : "Mic on" };
  if (cmd === "mute") return { ok: true, message: r.spkMuted ? "Sound muted" : "Sound on" };
  if (cmd === "volup" || cmd === "voldown") return { ok: true, message: `Volume ${r.volume}%` };
  if (cmd === "musicup" || cmd === "musicdown") return { ok: true, message: `Music volume ${r.musicVolume}%` };
  return { ok: true };
}

async function handleAction(a: Action): Promise<ActionResult> {
  switch (a.action) {
    case "shortcut": {
      const i = Number(a.index);
      if (!Number.isInteger(i) || i < 0 || i >= shortcuts.length) return { ok: false, error: "No such tile" };
      const sc = shortcuts[i];
      if (!sc) return { ok: false, error: "Not set up" };
      if (sc.kind === "brightup" || sc.kind === "brightdown") return changeBrightness(sc.kind === "brightup" ? 10 : -10);
      if (MEDIA_KINDS.has(sc.kind) && helper.running) return helperCommand(sc.kind);
      return runShortcut(sc);
    }
    case "media":
      if (a.cmd === "startmusic") {
        // Normally it brings Apple Music to the front and double-clicks a song. In a game that would
        // throw you out of it, so it starts playback in the background instead (see applemusic.ps1).
        const inGame = !!(state.steam && state.steam.playing);
        const r = await startAppleMusic(inGame);
        if (!r.ok) return { ok: false, error: r.error || "Couldn't start Apple Music" };
        return { ok: true, message: r.queue ? "Playing your queue on shuffle" : "Shuffling all songs" };
      }
      if (!MEDIA_KINDS.has(a.cmd)) return { ok: false, error: "Unknown command" };
      if (a.cmd === "shuffle" || a.cmd === "musicup" || a.cmd === "musicdown") {
        return helper.running ? helperCommand(a.cmd) : { ok: false, error: "Not available right now" };
      }
      if (helper.running) return helperCommand(a.cmd);
      return runShortcut({ label: a.cmd, kind: a.cmd, arg: "" });
    case "steam": {
      const id = Number(a.id);
      if (!steam.isKnownGame(id)) return { ok: false, error: "Not an installed game" };
      const r = await launchGame(id);
      return r.ok ? { ok: true, message: "Launching…" } : r;
    }
    case "brightness":
      return changeBrightness(Number(a.step) || 0, a.level === undefined ? undefined : Number(a.level));
    case "discord":
      if (!["mute", "deaf", "volume", "localmute"].includes(a.op)) return { ok: false, error: "Unknown Discord action" };
      return discord.action(a.op, typeof a.user === "string" ? a.user : undefined, a.level === undefined ? undefined : Number(a.level));
    case "speedtest":
      void network.speedTest().then(() => push("network", network.snapshot()));
      setTimeout(() => push("network", network.snapshot()), 100);
      return { ok: true, message: "Speed test started" };
  }
  return { ok: false, error: "Unknown action" };
}

// ---------- brightness ----------

// Change the Car Thing's brightness by a step or to a level (both in %), and remember it.
// During night hours this changes the night level.
async function changeBrightness(stepPct: number, levelPct?: number): Promise<ActionResult> {
  const night = isNight(cfg);
  const key = night ? "nightBrightness" : "brightness";
  const cur = Math.round((cfg[key] / 255) * 100);
  let pct = levelPct !== undefined && Number.isFinite(levelPct) ? levelPct : cur + stepPct;
  // Snap to steps of 10 so the knob lands on round numbers; daytime never goes fully dark.
  pct = Math.max(night ? 0 : 5, Math.min(100, Math.round(pct / (Math.abs(stepPct) || 1)) * (Math.abs(stepPct) || 1)));
  if (!night && pct < 5) pct = 5;
  const next = mergeConfig(cfg, { [key]: Math.round((pct / 100) * 255) });
  saveConfig(next);
  cfg = next;
  push("config", configPayload());
  void applyBrightness(true); // answer now; the write catches up with the newest level
  if (!link.serial) return { ok: false, error: "Car Thing not connected" };
  return { ok: true, message: `${night ? "Night brightness" : "Brightness"} ${pct}%` };
}

// One write at a time, always of the newest level: adb commands are spaced 1.5 s apart, so writing
// every press made the screen step through each level for seconds after fast presses. Presses that
// come in while a write is running only change the level the next write uses.
let lastBrightness = -1;
let wantedBrightness = -1;
let brightnessWrite: Promise<void> | null = null;
function applyBrightness(force = false): Promise<void> {
  if (!link.serial) return Promise.resolve();
  wantedBrightness = isNight(cfg) ? cfg.nightBrightness : cfg.brightness;
  if (brightnessWrite) return brightnessWrite;
  if (force) lastBrightness = -1;
  if (wantedBrightness === lastBrightness) return Promise.resolve();
  brightnessWrite = (async () => {
    while (wantedBrightness !== lastBrightness) {
      const level = wantedBrightness;
      try {
        await setBrightness(level);
        lastBrightness = level;
      } catch (err) {
        console.warn("[brightness]", err instanceof Error ? err.message : err);
        return;
      }
    }
  })().finally(() => (brightnessWrite = null));
  return brightnessWrite;
}

// ---------- HTTP ----------

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

function readBody(req: http.IncomingMessage, limit = 64 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      body += c;
      if (body.length > limit) {
        reject(new Error("too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function json(res: http.ServerResponse, code: number, obj: unknown) {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}

function serveFile(res: http.ServerResponse, file: string, cache = false) {
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": cache ? "max-age=31536000, immutable" : "no-cache",
    });
    res.end(data);
  });
}

// Settings as the settings page sees them: secrets are never sent back, only whether they are set.
function publicConfig() {
  return {
    ...cfg,
    githubToken: "",
    githubTokenSet: !!cfg.githubToken,
    calendarsSet: !!cfg.calendars,
    calendars: "",
    discordSecret: "",
    discordSecretSet: !!cfg.discordSecret,
  };
}

const server = http.createServer(async (req, res) => {
  // Only answer requests addressed to this machine (blocks DNS-rebinding tricks from web pages).
  const host = (req.headers.host || "").toLowerCase();
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) {
    res.writeHead(403);
    res.end();
    return;
  }
  // Changes only from Sidecar's own pages (the settings page and the Car Thing screen).
  const origin = req.headers.origin || "";
  if (req.method === "POST" && origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
    res.writeHead(403);
    res.end();
    return;
  }
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const p = url.pathname;
  try {
    if (p === "/ping") {
      res.writeHead(200, { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "Content-Type": "text/plain" });
      res.end("sidecar");
      return;
    }
    if (p === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write("retry: 2000\n\n");
      clients.add(res);
      push("config", configPayload());
      push("shortcuts", tilesPayload());
      for (const [k, v] of Object.entries(state)) {
        if (k !== "config" && k !== "shortcuts" && v !== undefined) res.write(`event: ${k}\ndata: ${JSON.stringify(v)}\n\n`);
      }
      if (!state.alerts) checkAlerts();
      const keepalive = setInterval(() => res.write(": keepalive\n\n"), 15_000);
      req.on("close", () => {
        clearInterval(keepalive);
        clients.delete(res);
        lastClientAt = Date.now();
      });
      due.claude = 0;
      tick();
      return;
    }
    if (p === "/api/action" && req.method === "POST") {
      const a = JSON.parse(await readBody(req)) as Action;
      const r = await handleAction(a);
      if (!r.ok) console.warn(`[action] ${a.action} failed: ${r.error}`);
      json(res, 200, r);
      return;
    }
    if (p === "/art") {
      if (!helper.art) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": helper.art[0] === 0x89 ? "image/png" : "image/jpeg", "Cache-Control": "max-age=3600" });
      res.end(helper.art);
      return;
    }
    const cover = /^\/steam\/(\d+)\.jpg$/.exec(p);
    if (cover) {
      const img = await steamCover(Number(cover[1]));
      if (!img) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "max-age=86400" });
      res.end(img);
      return;
    }
    const av = /^\/discord\/avatar\/(\d{5,22})$/.exec(p);
    if (av) {
      const img = await discordAvatar(av[1]);
      if (!img) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "max-age=3600" });
      res.end(img);
      return;
    }
    if (p === "/api/discord/connect" && req.method === "POST") {
      json(res, 200, await discord.authorize());
      return;
    }
    if (p === "/api/discord/signout" && req.method === "POST") {
      discord.signOut();
      json(res, 200, { ok: true });
      return;
    }
    if (p === "/settings") {
      serveFile(res, SETTINGS_PAGE);
      return;
    }
    if (p === "/api/config") {
      if (req.method === "GET") {
        json(res, 200, { config: publicConfig(), discord: discord.snapshot().status, discordMessage: discord.snapshot().message, redirectUri: REDIRECT_URI, pages: PAGE_IDS, defaults: { ...DEFAULTS, githubToken: "", calendars: "", discordSecret: "" }, device: link.serial, configPath: configFile() });
        return;
      }
      if (req.method === "POST") {
        // Only same-origin pages may change settings.
        const origin = req.headers.origin || "";
        if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
          json(res, 403, { ok: false });
          return;
        }
        const body = JSON.parse(await readBody(req));
        // Empty secret fields mean "keep the current one" unless explicitly cleared.
        if (body.githubToken === "" && !body.clearGithubToken) delete body.githubToken;
        if (body.calendars === "" && !body.clearCalendars) delete body.calendars;
        if (body.discordSecret === "" && !body.clearDiscordSecret) delete body.discordSecret;
        const next = mergeConfig(cfg, body);
        saveConfig(next);
        applyConfig(next);
        json(res, 200, { ok: true, config: publicConfig() });
        return;
      }
    }
    if (p === "/api/install-loader" && req.method === "POST") {
      if (!link.serial) {
        json(res, 409, { ok: false, error: "Car Thing not connected" });
        return;
      }
      await installLoader(LOADER, cfg.port);
      json(res, 200, { ok: true });
      return;
    }
    // Static UI files.
    const rel = p === "/" ? "index.html" : decodeURIComponent(p.slice(1));
    const file = path.join(UI_DIR, rel);
    if (!file.startsWith(UI_DIR + path.sep) && file !== path.join(UI_DIR, "index.html")) {
      res.writeHead(403);
      res.end();
      return;
    }
    serveFile(res, file, /-[A-Za-z0-9_]{8}\.(js|css)$/.test(rel));
  } catch (err) {
    console.warn("[http]", err instanceof Error ? err.message : err);
    if (!res.headersSent) json(res, 400, { ok: false, error: "bad request" });
    else res.end();
  }
});

// ---------- start ----------

const link = new DeviceLink(cfg.port, async () => {
  const level = isNight(cfg) ? cfg.nightBrightness : cfg.brightness;
  try {
    const r = await connectSetup(level);
    lastBrightness = level;
    if (!r.watchdog) {
      console.log("[adb] installing the adbd watchdog on the Car Thing");
      await installWatchdog(WATCHDOG);
      console.log("[adb] adbd watchdog installed");
    }
    if (!r.loader && r.backup) {
      // It was installed before (the backup of the original screen is on /var, which both system
      // slots share) and is gone now: after repeated failed boots the Car Thing falls back to its
      // other system slot, which still has the stock screen. Put Sidecar's back.
      console.log("[adb] Sidecar's screen is missing on the Car Thing (system slot switch?), reinstalling");
      await installLoader(LOADER, cfg.port);
      console.log("[adb] Sidecar's screen reinstalled");
    } else if (!r.loader) {
      console.log("[adb] Sidecar is not installed on the Car Thing yet (settings page: Install)");
    }
  } catch (err) {
    console.warn("[adb] setup failed:", err instanceof Error ? err.message : err);
  }
}, () => !clients.size && Date.now() - lastClientAt > 20_000);

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(`[sidecar] port ${cfg.port} is in use: is Sidecar already running?`);
    process.exit(1);
  }
  throw err;
});

server.listen(cfg.port, "127.0.0.1", () => {
  console.log(`[sidecar] listening on http://127.0.0.1:${cfg.port}  (settings: http://127.0.0.1:${cfg.port}/settings)`);
  primeStats();
  helper.start();
  link.start();
  discord.start();
  setInterval(tick, 500);
  setInterval(checkAlerts, 2000);
  setInterval(() => void applyBrightness(), 60_000);
});

function shutdown() {
  discord.stop();
  helper.stop();
  link.stop();
  network.close();
  process.exit(0);
}
// When Sidecar's own code changes, exit; scripts/start-hidden.vbs starts it again (as admin).
if (process.env.SIDECAR_SUPERVISED === "1") {
  let restartTimer: NodeJS.Timeout | undefined;
  // Windows also reports reads (antivirus, search indexing) as changes: restart only when the
  // file's contents differ from what they were at startup.
  const hashes = new Map<string, string>();
  const hashOf = (file: string) => {
    try {
      return createHash("sha1").update(fs.readFileSync(file)).digest("hex");
    } catch {
      return "";
    }
  };
  for (const dir of ["companion", "shared"]) {
    try {
      for (const f of fs.readdirSync(path.join(ROOT, dir), { recursive: true }) as string[]) {
        if (/\.(ts|ps1)$/.test(f)) hashes.set(path.join(ROOT, dir, f), hashOf(path.join(ROOT, dir, f)));
      }
      fs.watch(path.join(ROOT, dir), { recursive: true }, (_e, name) => {
        if (!name || !/\.(ts|ps1)$/.test(String(name))) return;
        const file = path.join(ROOT, dir, String(name));
        clearTimeout(restartTimer);
        restartTimer = setTimeout(() => {
          const h = hashOf(file);
          if (h && h === hashes.get(file)) return;
          console.log(`[sidecar] ${name} changed, restarting`);
          shutdown();
        }, 800);
      });
    } catch {
      // no auto-restart
    }
  }
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
