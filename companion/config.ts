// Sidecar settings, kept in ~/.sidecar/config.json and edited on the settings page (http://127.0.0.1:8891/settings).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SHORTCUT_COUNT = 16;
export const PAGE_IDS = ["home", "pc", "claude", "calendar", "weather", "media", "network", "shortcuts", "steam", "github", "discord"] as const;
export type PageId = (typeof PAGE_IDS)[number];

export interface Config {
  port: number;
  city: string;
  units: "metric" | "imperial";
  clock24: boolean;
  calendars: string; // ICS links separated by spaces or new lines (secret: never logged)
  calendarDays: number;
  statsInterval: number; // seconds
  shortcuts: string[]; // "Label | action"
  presets: PageId[]; // pages for top buttons 1-4
  hiddenPages: PageId[]; // pages left out of the rail
  brightness: number; // 0-255 during the day
  nightBrightness: number; // 0-255 during night hours
  nightStart: number; // hour 0-23
  nightEnd: number; // hour 0-23
  githubUser: string;
  githubToken: string; // secret: never logged or sent to the Car Thing
  steamPath: string; // empty = find it automatically
  discordClientId: string; // the user's own Discord application
  discordSecret: string; // secret: never logged or sent to the Car Thing
}

export const DEFAULTS: Config = {
  port: 8891,
  city: "",
  units: "imperial",
  clock24: false,
  calendars: "",
  calendarDays: 7,
  statsInterval: 2,
  shortcuts: [
    "Lock | lock",
    "Mic | micmute",
    "Speaker | mute",
    "Play | playpause",
    "Prev | prev",
    "Next | next",
    "Vol − | voldown",
    "Vol + | volup",
    "Downloads | open %USERPROFILE%\\Downloads",
    "Task Manager | taskmgr",
    "Calculator | calc",
    "Brighter | brightup",
    "Dimmer | brightdown",
    "",
    "",
    "",
    "",
    "",
  ],
  presets: ["home", "media", "claude", "shortcuts"],
  hiddenPages: [],
  brightness: 180,
  nightBrightness: 25,
  nightStart: 23,
  nightEnd: 7,
  githubUser: "",
  githubToken: "",
  steamPath: "",
  discordClientId: "",
  discordSecret: "",
};

export function dataDir(): string {
  return process.env.SIDECAR_HOME || path.join(os.homedir(), ".sidecar");
}

export function configFile(): string {
  return path.join(dataDir(), "config.json");
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// Merge a (possibly partial or hand-edited) object into a config, validating every field.
export function mergeConfig(current: Config, incoming: Record<string, unknown> | null | undefined): Config {
  const next: Config = { ...current, shortcuts: current.shortcuts.slice(), presets: current.presets.slice(), hiddenPages: (current.hiddenPages || []).slice() };
  if (!incoming || typeof incoming !== "object") return next;
  const str = (k: string) => (typeof incoming[k] === "string" ? (incoming[k] as string) : undefined);
  const num = (k: string) => {
    const v = incoming[k];
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    return isFinite(n) ? n : undefined;
  };
  const bool = (k: string) => (typeof incoming[k] === "boolean" ? (incoming[k] as boolean) : undefined);

  const port = num("port");
  if (port !== undefined) next.port = clamp(Math.round(port), 1024, 65535);
  const city = str("city");
  if (city !== undefined) next.city = city.trim();
  const units = str("units");
  if (units === "metric" || units === "imperial") next.units = units;
  const c24 = bool("clock24");
  if (c24 !== undefined) next.clock24 = c24;
  const cals = str("calendars");
  if (cals !== undefined) next.calendars = cals.trim();
  const days = num("calendarDays");
  if (days !== undefined) next.calendarDays = clamp(Math.round(days), 1, 30);
  const iv = num("statsInterval");
  if (iv !== undefined) next.statsInterval = clamp(iv, 1, 10);
  if (Array.isArray(incoming.shortcuts)) {
    for (let i = 0; i < SHORTCUT_COUNT; i++) {
      const s = incoming.shortcuts[i];
      if (typeof s === "string") next.shortcuts[i] = s.trim();
    }
  }
  if (Array.isArray(incoming.hiddenPages)) {
    // Home can't be hidden: it is where the back button goes.
    next.hiddenPages = incoming.hiddenPages.filter((x): x is PageId => (PAGE_IDS as readonly string[]).includes(x as string) && x !== "home");
  }
  if (Array.isArray(incoming.presets)) {
    const p = incoming.presets.filter((x): x is PageId => (PAGE_IDS as readonly string[]).includes(x as string)).slice(0, 4);
    if (p.length === 4) next.presets = p;
  }
  const b = num("brightness");
  if (b !== undefined) next.brightness = clamp(Math.round(b), 5, 255);
  const nb = num("nightBrightness");
  if (nb !== undefined) next.nightBrightness = clamp(Math.round(nb), 0, 255);
  const ns = num("nightStart");
  if (ns !== undefined) next.nightStart = clamp(Math.round(ns), 0, 23);
  const ne = num("nightEnd");
  if (ne !== undefined) next.nightEnd = clamp(Math.round(ne), 0, 23);
  const gu = str("githubUser");
  if (gu !== undefined) next.githubUser = gu.trim();
  const gt = str("githubToken");
  if (gt !== undefined) next.githubToken = gt.trim();
  const dc = str("discordClientId");
  if (dc !== undefined) next.discordClientId = dc.trim();
  const ds = str("discordSecret");
  if (ds !== undefined) next.discordSecret = ds.trim();
  const sp = str("steamPath");
  if (sp !== undefined) next.steamPath = sp.trim();
  return next;
}

export function loadConfig(): Config {
  try {
    return mergeConfig(DEFAULTS, JSON.parse(fs.readFileSync(configFile(), "utf8")));
  } catch {
    return mergeConfig(DEFAULTS, {});
  }
}

export function saveConfig(cfg: Config) {
  fs.mkdirSync(dataDir(), { recursive: true });
  const tmp = configFile() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, configFile());
}

export function isNight(cfg: Config, d = new Date()): boolean {
  const h = d.getHours();
  if (cfg.nightStart === cfg.nightEnd) return false;
  return cfg.nightStart < cfg.nightEnd ? h >= cfg.nightStart && h < cfg.nightEnd : h >= cfg.nightStart || h < cfg.nightEnd;
}

// Split the calendars setting into fetchable URLs (webcal:// becomes https://).
export function calendarUrls(setting: string): string[] {
  return setting
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.replace(/^webcals?:\/\//i, "https://"))
    .filter((s) => /^https?:\/\//i.test(s));
}
