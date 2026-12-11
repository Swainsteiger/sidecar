// Game FPS from Intel PresentMon (bin/presentmon/*.exe), which reads frame timing from Windows ETW.
// Windows only lets admins or members of the "Performance Log Users" group start that trace; without
// either, `status` says so and FPS stays empty. One PresentMon runs per game process, streaming CSV.

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BIN_DIR = fileURLToPath(new URL("../bin/presentmon/", import.meta.url));
const WINDOW_MS = 5000;
const SESSION = "SidecarFPS";

export function presentMonPath(): string | null {
  try {
    const exe = fs.readdirSync(BIN_DIR).filter((f) => /^PresentMon.*\.exe$/i.test(f)).sort().pop();
    return exe ? path.join(BIN_DIR, exe) : null;
  } catch {
    return null;
  }
}

// 1% low: the frame rate at the slowest 1% of frame times.
export function fpsStats(frameTimesMs: number[]): { avg: number; low1: number; frameMs: number } | null {
  const ft = frameTimesMs.filter((x) => x > 0 && x < 1000);
  if (ft.length < 5) return null;
  const total = ft.reduce((a, b) => a + b, 0);
  const sorted = ft.slice().sort((a, b) => b - a);
  const worst = sorted.slice(0, Math.max(1, Math.floor(sorted.length / 100)));
  const worstAvg = worst.reduce((a, b) => a + b, 0) / worst.length;
  return { avg: (ft.length * 1000) / total, low1: 1000 / worstAvg, frameMs: total / ft.length };
}

export class FpsMonitor {
  status: "ok" | "missing" | "denied" | "idle" | "error" = "idle";
  private child: ChildProcess | null = null;
  private pid = 0;
  private frames: { at: number; ms: number }[] = [];
  private col = -1;
  private buf = "";
  private deniedAt = 0;

  // Follow this process (0 = none). Cheap to call every few seconds.
  track(pid: number) {
    if (pid === this.pid && (this.child || Date.now() - this.deniedAt < 60_000)) return;
    this.stop();
    this.pid = pid;
    if (!pid) return;
    const exe = presentMonPath();
    if (!exe) {
      this.status = "missing";
      return;
    }
    const args = [
      "--process_id", String(pid),
      "--output_stdout", "--no_console_stats", "--v2_metrics",
      "--session_name", SESSION, "--stop_existing_session", "--terminate_on_proc_exit",
    ];
    const child = spawn(exe, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    this.child = child;
    this.col = -1;
    this.buf = "";
    let err = "";
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (d: string) => this.onData(d));
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (d: string) => (err += d));
    child.on("error", () => (this.status = "error"));
    child.on("exit", () => {
      if (this.child !== child) return;
      this.child = null;
      if (/access denied|Performance Log Users/i.test(err)) {
        this.status = "denied";
        this.deniedAt = Date.now();
      } else if (this.status !== "denied") this.status = "idle";
    });
  }

  private onData(d: string) {
    this.buf += d;
    const lines = this.buf.split(/\r?\n/);
    this.buf = lines.pop() || "";
    const now = Date.now();
    for (const line of lines) {
      const cells = line.split(",");
      if (this.col < 0) {
        // Header row: v2 calls it FrameTime, v1 MsBetweenPresents.
        this.col = cells.indexOf("FrameTime");
        if (this.col < 0) this.col = cells.indexOf("MsBetweenPresents");
        continue;
      }
      const ms = Number(cells[this.col]);
      if (ms > 0) {
        this.frames.push({ at: now, ms });
        this.status = "ok";
      }
    }
    const cutoff = now - WINDOW_MS;
    let i = 0;
    while (i < this.frames.length && this.frames[i].at < cutoff) i++;
    if (i) this.frames.splice(0, i);
  }

  stats() {
    const cutoff = Date.now() - WINDOW_MS;
    return fpsStats(this.frames.filter((f) => f.at >= cutoff).map((f) => f.ms));
  }

  stop() {
    if (this.child) {
      const c = this.child;
      this.child = null;
      c.kill();
    }
    this.frames = [];
    this.pid = 0;
    if (this.status !== "denied" && this.status !== "missing") this.status = "idle";
  }
}
