// Runs companion/win/helper.ps1 and turns its JSON lines into media, audio and network state.
// Restarts it if it dies. Commands get an id and resolve with the helper's answer.

import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";

export interface MediaState {
  app: string; // e.g. "Spotify", "Apple Music", "Chrome"
  title: string;
  artist: string;
  album: string;
  playing: boolean;
  pos: number; // seconds
  dur: number;
  artVersion: number; // changes when the cover changes; 0 = no cover
  shuffle: boolean | null; // null: the player can't shuffle
}

export interface AudioState {
  micMuted: boolean | null; // null: no microphone
  spkMuted: boolean | null;
  volume: number | null;
  musicVolume: number | null; // the playing app's own volume in the mixer; null: no app or no sound yet
}

export function appName(aumid: string): string {
  const s = aumid.toLowerCase();
  if (s.includes("spotify")) return "Spotify";
  if (s.includes("applemusic")) return "Apple Music";
  if (s.includes("chrome")) return "Chrome";
  if (s.includes("msedge")) return "Edge";
  if (s.includes("firefox")) return "Firefox";
  if (s.includes("zunemusic") || s.includes("media player")) return "Media Player";
  if (s.includes("tidal")) return "TIDAL";
  if (s.includes("vlc")) return "VLC";
  const tail = aumid.split(/[\\/!]/).filter(Boolean).pop() || aumid;
  return tail.replace(/\.exe$/i, "").replace(/^[A-Za-z0-9]+\./, "");
}

// Apple Music puts "Artist — Album" in the artist field and leaves album empty.
export function splitArtist(artist: string, album: string): { artist: string; album: string } {
  if (!album && artist.includes(" — ")) {
    const i = artist.indexOf(" — ");
    return { artist: artist.slice(0, i), album: artist.slice(i + 3) };
  }
  return { artist, album };
}

export class WinHelper extends EventEmitter {
  media: MediaState | null = null;
  audio: AudioState = { micMuted: null, spkMuted: null, volume: null, musicVolume: null };
  net: { rx: number; tx: number; t: number } | null = null;
  art: Buffer | null = null;
  artVersion = 0;
  // The Car Thing caches /art?v=<n>, so a version must never be reused, not even after a restart:
  // count up from the start time.
  private artSeq = Date.now();
  private proc: ChildProcess | null = null;
  private buf = "";
  private nextId = 1;
  private waiting = new Map<string, (r: any) => void>();
  private stopped = false;
  private restarts = 0;

  start() {
    this.stopped = false;
    const script = fileURLToPath(new URL("./win/helper.ps1", import.meta.url));
    const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc = p;
    p.stdout!.setEncoding("utf8");
    p.stdout!.on("data", (chunk: string) => {
      this.buf += chunk;
      let nl: number;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (line) this.onLine(line);
      }
    });
    p.stderr!.setEncoding("utf8");
    p.stderr!.on("data", (d: string) => {
      const msg = d.trim().split(/\r?\n/)[0];
      if (msg) console.warn("[helper]", msg.slice(0, 200));
    });
    p.on("exit", (code) => {
      this.proc = null;
      for (const [, res] of this.waiting) res({ ok: false, error: "helper stopped" });
      this.waiting.clear();
      if (this.stopped) return;
      this.restarts++;
      const delay = Math.min(60_000, 2000 * this.restarts);
      console.warn(`[helper] exited (${code}), restarting in ${delay / 1000}s`);
      setTimeout(() => !this.stopped && this.start(), delay);
    });
  }

  stop() {
    this.stopped = true;
    if (this.proc) this.proc.stdin!.end();
  }

  get running() {
    return !!this.proc;
  }

  command(cmd: string, arg?: string | number): Promise<{ ok: boolean; error?: string; [k: string]: unknown }> {
    if (!this.proc) return Promise.resolve({ ok: false, error: "helper not running" });
    const id = String(this.nextId++);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve({ ok: false, error: "no answer" });
      }, 8000);
      this.waiting.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      this.proc!.stdin!.write(`${id} ${cmd}${arg !== undefined ? " " + arg : ""}\n`);
    });
  }

  private onLine(line: string) {
    let j: any;
    try {
      j = JSON.parse(line);
    } catch {
      return;
    }
    if (j.ack !== undefined) {
      const res = this.waiting.get(String(j.ack));
      this.waiting.delete(String(j.ack));
      if (typeof j.micMuted === "boolean") this.audio.micMuted = j.micMuted;
      if (typeof j.spkMuted === "boolean") this.audio.spkMuted = j.spkMuted;
      if (typeof j.volume === "number" && j.volume >= 0) this.audio.volume = j.volume;
      if (typeof j.musicVolume === "number" && j.musicVolume >= 0) this.audio.musicVolume = j.musicVolume;
      if (res) res(j);
      this.emit("audio", this.audio);
      return;
    }
    if (j.warn) {
      console.warn("[helper]", j.warn);
      return;
    }
    if (typeof j.art === "string") {
      this.art = j.art ? Buffer.from(j.art, "base64") : null;
      this.artVersion = this.art ? ++this.artSeq : 0;
      if (this.media) this.media.artVersion = this.artVersion;
      return;
    }
    if (j.t) {
      this.restarts = 0;
      const tri = (v: unknown) => (v === 1 ? true : v === 0 ? false : null);
      this.audio = {
        micMuted: tri(j.micMuted),
        spkMuted: tri(j.spkMuted),
        volume: typeof j.volume === "number" && j.volume >= 0 ? j.volume : null,
        musicVolume: typeof j.musicVolume === "number" && j.musicVolume >= 0 ? j.musicVolume : null,
      };
      const m = j.media;
      if (m && (m.title || m.artist)) {
        const { artist, album } = splitArtist(String(m.artist || ""), String(m.album || ""));
        this.media = {
          app: appName(String(m.app || "")),
          title: String(m.title || ""),
          artist,
          album,
          playing: m.status === 4,
          pos: Number(m.pos) || 0,
          dur: Number(m.dur) || 0,
          artVersion: this.artVersion,
          shuffle: typeof m.shuffle === "boolean" ? m.shuffle : null,
        };
      } else {
        this.media = null;
      }
      if (j.net && typeof j.net.rx === "number") this.net = { rx: j.net.rx, tx: j.net.tx, t: j.t };
      this.emit("state");
    }
  }
}

// Opens Apple Music and plays the whole library shuffled (see win/applemusic.ps1). One run at a time.
// quiet: a game is running, so never take the focus or move the mouse; `queue` in the result means
// Apple Music already had a queue loaded and that was resumed instead of the whole library.
type MusicStart = { ok: boolean; error?: string; queue?: boolean };
let startingMusic: Promise<MusicStart> | null = null;
export function startAppleMusic(quiet = false): Promise<MusicStart> {
  if (startingMusic) return startingMusic;
  const script = fileURLToPath(new URL("./win/applemusic.ps1", import.meta.url));
  startingMusic = new Promise<MusicStart>((resolve) => {
    const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script];
    if (quiet) args.push("-Quiet");
    const p = spawn("powershell.exe", args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let out = "";
    p.stdout!.setEncoding("utf8");
    p.stdout!.on("data", (d: string) => (out += d));
    const timer = setTimeout(() => p.kill(), 60_000);
    p.on("error", (e) => resolve({ ok: false, error: e.message }));
    p.on("exit", () => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out.trim().split(/\r?\n/).pop() || "");
        resolve({ ok: !!j.ok, error: typeof j.error === "string" ? j.error : undefined, queue: j.queue === true });
      } catch {
        resolve({ ok: false, error: "Apple Music took too long" });
      }
    });
  }).finally(() => (startingMusic = null));
  return startingMusic;
}
