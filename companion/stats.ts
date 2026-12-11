// PC stats: CPU, RAM, system drive, NVIDIA GPU and internet latency. Windows-first, Node standard library only.

import os from "node:os";
import fs from "node:fs";
import net from "node:net";
import { execFile } from "node:child_process";
import type { GpuStats, StatsData } from "../shared/types.ts";

const GB = 1024 ** 3;

let lastCpu: { idle: number; total: number } | null = null;

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

function cpuPercent(): number {
  const now = cpuTimes();
  const prev = lastCpu;
  lastCpu = now;
  if (!prev) return 0;
  const total = now.total - prev.total;
  const idle = now.idle - prev.idle;
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, (1 - idle / total) * 100));
}

function cpuName(): string {
  const model = os.cpus()[0]?.model || "CPU";
  return model
    .replace(/\(R\)|\(TM\)|CPU|Processor|\d+-Core/gi, "")
    .replace(/@.*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function diskPercent(): Promise<number | undefined> {
  try {
    const drive = (process.env.SystemDrive || "C:") + "\\";
    const s = await fs.promises.statfs(drive);
    if (!s.blocks) return undefined;
    return ((s.blocks - s.bavail) / s.blocks) * 100;
  } catch {
    return undefined;
  }
}

// ---------- GPU ----------

let gpuRetryAt = 0;
let gpuCache: GpuStats | undefined;

export function parseNvidiaSmi(out: string): GpuStats | undefined {
  const line = out.split(/\r?\n/).find((l) => l.trim());
  if (!line) return undefined;
  const [name, util, temp, used, total, power] = line.split(",").map((s) => s.trim());
  const n = (s: string | undefined) => {
    const v = parseFloat(s || "");
    return isFinite(v) ? v : 0;
  };
  if (!name) return undefined;
  const p = parseFloat(power || "");
  return {
    name: name.replace(/^NVIDIA\s+/i, "").replace(/^GeForce\s+/i, ""),
    util: n(util),
    temp: n(temp),
    vramUsed: n(used) / 1024,
    vramTotal: n(total) / 1024,
    power: isFinite(p) ? p : undefined,
  };
}

function gpuStats(): Promise<GpuStats | undefined> {
  if (Date.now() < gpuRetryAt) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    execFile(
      "nvidia-smi",
      [
        "--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw",
        "--format=csv,noheader,nounits",
      ],
      { timeout: 3000, windowsHide: true },
      (err, stdout) => {
        const parsed = err ? undefined : parseNvidiaSmi(String(stdout));
        if (!parsed) {
          gpuRetryAt = Date.now() + 60_000; // no NVIDIA GPU or driver hiccup: try again in a minute
          gpuCache = undefined;
        } else {
          gpuCache = parsed;
        }
        resolve(parsed);
      }
    );
  });
}

// ---------- latency ----------

let latencyAt = 0;
let latencyCache: number | null | undefined;

export function tcpLatency(host = "1.1.1.1", port = 443, timeoutMs = 2000): Promise<number | null> {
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

// ---------- sample ----------

export async function sampleStats(): Promise<StatsData> {
  const now = Date.now();
  const latencyDue = now - latencyAt >= 10_000;
  if (latencyDue) latencyAt = now;
  const [disk, gpu, latency] = await Promise.all([
    diskPercent(),
    gpuStats(),
    latencyDue ? tcpLatency() : Promise.resolve(latencyCache),
  ]);
  latencyCache = latency;
  const total = os.totalmem();
  return {
    cpu: cpuPercent(),
    cpuName: cpuName(),
    ramUsed: (total - os.freemem()) / GB,
    ramTotal: total / GB,
    disk,
    gpu: gpu || gpuCache,
    latency,
    at: now,
  };
}

// Prime the CPU counters so the first real sample has a delta.
export function primeStats() {
  cpuPercent();
}
