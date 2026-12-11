// Steam: the game running now (registry RunningAppID), recent games and playtime from the local
// config files (no API key), cover images from Steam's public CDN cached on disk, and launching a game.

import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { dataDir } from "./config.ts";

export interface SteamGame {
  id: number;
  name: string;
  lastPlayed: number; // epoch s
  minutes: number; // total playtime
  minutes2wk: number;
}

export interface SteamData {
  found: boolean;
  playing: { id: number; name: string; since: number } | null;
  recent: SteamGame[];
  at: number;
}

type Vdf = { [k: string]: string | Vdf };

// Minimal Valve KeyValues (VDF) parser: "key" "value" pairs and "key" { ... } blocks.
export function parseVdf(text: string): Vdf {
  const root: Vdf = {};
  const stack: Vdf[] = [root];
  const re = /"((?:[^"\\]|\\.)*)"|([{}])/g;
  let pendingKey: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const top = stack[stack.length - 1];
    if (m[2] === "{") {
      const obj: Vdf = {};
      if (pendingKey !== null) top[pendingKey] = obj;
      stack.push(obj);
      pendingKey = null;
    } else if (m[2] === "}") {
      if (stack.length > 1) stack.pop();
      pendingKey = null;
    } else {
      const s = m[1].replace(/\\(.)/g, "$1");
      if (pendingKey === null) pendingKey = s;
      else {
        top[pendingKey] = s;
        pendingKey = null;
      }
    }
  }
  return root;
}

function child(o: Vdf | string | undefined, key: string): Vdf | undefined {
  if (!o || typeof o === "string") return undefined;
  const k = Object.keys(o).find((x) => x.toLowerCase() === key.toLowerCase());
  const v = k ? o[k] : undefined;
  return v && typeof v === "object" ? v : undefined;
}

function regQuery(key: string, value: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("reg.exe", ["query", key, "/v", value], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
      if (err) return resolve(null);
      const m = new RegExp(`${value}\\s+REG_\\w+\\s+(.*)`, "i").exec(String(stdout));
      resolve(m ? m[1].trim() : null);
    });
  });
}

const NOT_GAMES = new Set([228980, 7, 760, 1070560, 1391110, 1628350, 250820]); // redistributables, runtimes, SteamVR

export class SteamWatcher {
  private steamPath = "";
  private names = new Map<number, string>();
  private namesAt = 0;
  private playing: SteamData["playing"] = null;
  private dirs = new Map<number, string>();
  private override: string;

  constructor(steamPathSetting = "") {
    this.override = steamPathSetting;
  }

  private async findSteam(): Promise<string> {
    if (this.override && fs.existsSync(this.override)) return this.override;
    const reg = await regQuery("HKCU\\Software\\Valve\\Steam", "SteamPath");
    if (reg && fs.existsSync(reg)) return path.normalize(reg);
    const def = "C:\\Program Files (x86)\\Steam";
    return fs.existsSync(def) ? def : "";
  }

  private libraries(): string[] {
    const libs = new Set<string>([path.join(this.steamPath, "steamapps")]);
    try {
      const v = parseVdf(fs.readFileSync(path.join(this.steamPath, "steamapps", "libraryfolders.vdf"), "utf8"));
      const lf = child(v, "libraryfolders");
      if (lf) {
        for (const k of Object.keys(lf)) {
          const entry = lf[k];
          if (typeof entry === "object" && typeof entry.path === "string") libs.add(path.join(entry.path, "steamapps"));
        }
      }
    } catch {
      // only the main library
    }
    return [...libs];
  }

  // Install folder of the game running now, to find its process.
  playingDir(): string | null {
    return this.playing ? this.dirs.get(this.playing.id) || null : null;
  }

  private loadNames() {
    if (Date.now() - this.namesAt < 5 * 60_000) return;
    this.namesAt = Date.now();
    for (const lib of this.libraries()) {
      let files: string[] = [];
      try {
        files = fs.readdirSync(lib).filter((f) => /^appmanifest_\d+\.acf$/.test(f));
      } catch {
        continue;
      }
      for (const f of files) {
        try {
          const st = child(parseVdf(fs.readFileSync(path.join(lib, f), "utf8")), "AppState");
          const id = Number(st && st.appid);
          if (st && id && typeof st.name === "string") this.names.set(id, st.name);
          if (st && id && typeof st.installdir === "string") this.dirs.set(id, path.join(lib, "common", st.installdir));
        } catch {
          // skip
        }
      }
    }
  }

  private recent(): SteamGame[] {
    const userdata = path.join(this.steamPath, "userdata");
    let users: string[] = [];
    try {
      users = fs.readdirSync(userdata).filter((u) => /^\d+$/.test(u) && u !== "0");
    } catch {
      return [];
    }
    const games = new Map<number, SteamGame>();
    for (const u of users) {
      let v: Vdf;
      try {
        v = parseVdf(fs.readFileSync(path.join(userdata, u, "config", "localconfig.vdf"), "utf8"));
      } catch {
        continue;
      }
      const apps = child(child(child(child(child(v, "UserLocalConfigStore"), "Software"), "Valve"), "Steam"), "apps");
      if (!apps) continue;
      for (const k of Object.keys(apps)) {
        const a = apps[k];
        const id = Number(k);
        if (typeof a !== "object" || !id || NOT_GAMES.has(id)) continue;
        const last = Number(a.LastPlayed || 0);
        if (!last) continue;
        const prev = games.get(id);
        if (prev && prev.lastPlayed >= last) continue;
        games.set(id, {
          id,
          name: this.names.get(id) || `App ${id}`,
          lastPlayed: last,
          minutes: Number(a.Playtime || 0),
          minutes2wk: Number(a.Playtime2wks || 0),
        });
      }
    }
    return [...games.values()].filter((g) => this.names.has(g.id)).sort((a, b) => b.lastPlayed - a.lastPlayed).slice(0, 5);
  }

  async refresh(): Promise<SteamData> {
    if (!this.steamPath) this.steamPath = await this.findSteam();
    if (!this.steamPath) return { found: false, playing: null, recent: [], at: Date.now() };
    this.loadNames();
    const running = Number(await regQuery("HKCU\\Software\\Valve\\Steam", "RunningAppID")) || 0;
    if (!running) this.playing = null;
    else if (!this.playing || this.playing.id !== running) {
      this.playing = { id: running, name: this.names.get(running) || `App ${running}`, since: Math.floor(Date.now() / 1000) };
    }
    return { found: true, playing: this.playing, recent: this.recent(), at: Date.now() };
  }

  isKnownGame(id: number): boolean {
    return this.names.has(id);
  }
}

export function launchGame(id: number): Promise<{ ok: boolean; error?: string }> {
  if (!Number.isInteger(id) || id <= 0) return Promise.resolve({ ok: false, error: "bad game id" });
  return new Promise((resolve) => {
    // Through Explorer so the game starts as you, not as admin (Sidecar may run elevated for FPS).
    const p = spawn("explorer.exe", [`steam://rungameid/${id}`], { windowsHide: true, stdio: "ignore" });
    p.once("error", (e) => resolve({ ok: false, error: e.message }));
    p.once("exit", () => resolve({ ok: true })); // explorer.exe exits with 1 even when it worked
  });
}

// Header image (460×215) for a game, from Steam's CDN, cached in ~/.sidecar/cache/steam.
export async function steamCover(id: number): Promise<Buffer | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const dir = path.join(dataDir(), "cache", "steam");
  const file = path.join(dir, `${id}.jpg`);
  try {
    return fs.readFileSync(file);
  } catch {
    // not cached yet
  }
  try {
    const res = await fetch(`https://cdn.akamai.steamstatic.com/steam/apps/${id}/header.jpg`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, buf);
    return buf;
  } catch {
    return null;
  }
}
