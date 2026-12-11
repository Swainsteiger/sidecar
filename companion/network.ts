// Internet health: TCP-connect latency to 1.1.1.1:443 (fallback 8.8.8.8), jitter, packet loss,
// throughput from the adapter byte counters, data used today and this month, and a speed test.

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./config.ts";

export interface NetworkData {
  online: boolean;
  latency: number | null; // ms, last probe
  jitter: number | null; // ms, mean absolute difference between consecutive probes
  loss: number; // % of the last 30 probes that failed
  history: (number | null)[]; // last 60 latency samples, oldest first
  down: number; // bytes/s
  up: number;
  todayDown: number;
  todayUp: number;
  monthDown: number;
  monthUp: number;
  uptime: number; // s since the last drop (or since Sidecar started)
  lastDrop: number; // epoch s, 0 = none seen
  speedtest: { running: boolean; mbps?: number; at?: number; error?: string };
  at: number;
}

function probe(host: string, port = 443, timeoutMs = 2000): Promise<number | null> {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const sock = net.connect({ host, port });
    const done = (v: number | null) => {
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(timeoutMs, () => done(null));
    sock.once("error", () => done(null));
    sock.once("connect", () => done(Number(process.hrtime.bigint() - start) / 1e6));
  });
}

export function jitterOf(samples: (number | null)[]): number | null {
  const v = samples.filter((x): x is number => x !== null);
  if (v.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < v.length; i++) sum += Math.abs(v[i] - v[i - 1]);
  return sum / (v.length - 1);
}

interface Usage {
  day: string; // YYYY-MM-DD
  month: string; // YYYY-MM
  todayDown: number;
  todayUp: number;
  monthDown: number;
  monthUp: number;
}

const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export class NetworkMonitor {
  private history: (number | null)[] = [];
  private lastBytes: { rx: number; tx: number; t: number } | null = null;
  private rate = { down: 0, up: 0 };
  private usage: Usage;
  private usageSavedAt = 0;
  private wasOnline = true;
  private onlineSince = Date.now();
  private lastDrop = 0;
  private speed: NetworkData["speedtest"] = { running: false };

  constructor() {
    this.usage = this.loadUsage();
  }

  private usageFile() {
    return path.join(dataDir(), "netusage.json");
  }

  private loadUsage(): Usage {
    const fresh: Usage = { day: localDay(), month: localDay().slice(0, 7), todayDown: 0, todayUp: 0, monthDown: 0, monthUp: 0 };
    try {
      const u = JSON.parse(fs.readFileSync(this.usageFile(), "utf8"));
      return { ...fresh, ...u };
    } catch {
      return fresh;
    }
  }

  private saveUsage(force = false) {
    if (!force && Date.now() - this.usageSavedAt < 60_000) return;
    this.usageSavedAt = Date.now();
    try {
      fs.mkdirSync(dataDir(), { recursive: true });
      fs.writeFileSync(this.usageFile(), JSON.stringify(this.usage));
    } catch {
      // not fatal
    }
  }

  // Feed the adapter byte counters (from the Windows helper, about once a second).
  addBytes(b: { rx: number; tx: number; t: number }) {
    const prev = this.lastBytes;
    this.lastBytes = b;
    if (!prev || b.t <= prev.t) return;
    let drx = b.rx - prev.rx;
    let dtx = b.tx - prev.tx;
    if (drx < 0 || dtx < 0) return; // adapter reset
    const secs = (b.t - prev.t) / 1000;
    if (secs > 30) {
      drx = 0; // a gap (sleep): don't count it as a burst
      dtx = 0;
    }
    this.rate = { down: drx / secs, up: dtx / secs };
    const day = localDay();
    if (this.usage.day !== day) {
      this.usage.day = day;
      this.usage.todayDown = 0;
      this.usage.todayUp = 0;
    }
    if (this.usage.month !== day.slice(0, 7)) {
      this.usage.month = day.slice(0, 7);
      this.usage.monthDown = 0;
      this.usage.monthUp = 0;
    }
    this.usage.todayDown += drx;
    this.usage.todayUp += dtx;
    this.usage.monthDown += drx;
    this.usage.monthUp += dtx;
    this.saveUsage();
  }

  async probeOnce() {
    let ms = await probe("1.1.1.1");
    if (ms === null) ms = await probe("8.8.8.8");
    this.history.push(ms);
    if (this.history.length > 60) this.history.shift();
    const online = ms !== null;
    if (!online && this.wasOnline) this.lastDrop = Math.floor(Date.now() / 1000);
    if (online && !this.wasOnline) this.onlineSince = Date.now();
    this.wasOnline = online;
  }

  async speedTest(): Promise<void> {
    if (this.speed.running) return;
    this.speed = { running: true };
    const bytes = 25_000_000;
    try {
      const start = Date.now();
      const res = await fetch(`https://speed.cloudflare.com/__down?bytes=${bytes}`, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      let got = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
      }
      const secs = (Date.now() - start) / 1000;
      this.speed = { running: false, mbps: (got * 8) / secs / 1e6, at: Math.floor(Date.now() / 1000) };
    } catch (err) {
      this.speed = { running: false, error: err instanceof Error ? err.message : String(err), at: Math.floor(Date.now() / 1000) };
    }
  }

  snapshot(): NetworkData {
    const last30 = this.history.slice(-30);
    const fails = last30.filter((x) => x === null).length;
    const latency = this.history.length ? this.history[this.history.length - 1] : null;
    return {
      online: this.wasOnline,
      latency,
      jitter: jitterOf(last30),
      loss: last30.length ? (fails / last30.length) * 100 : 0,
      history: this.history.slice(),
      down: this.rate.down,
      up: this.rate.up,
      todayDown: this.usage.todayDown,
      todayUp: this.usage.todayUp,
      monthDown: this.usage.monthDown,
      monthUp: this.usage.monthUp,
      uptime: this.wasOnline ? Math.floor((Date.now() - this.onlineSince) / 1000) : 0,
      lastDrop: this.lastDrop,
      speedtest: { ...this.speed },
      at: Date.now(),
    };
  }

  close() {
    this.saveUsage(true);
  }
}
