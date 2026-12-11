// The game running now (from Steam): its process, CPU and RAM use, and the round trip to the
// servers it is connected to. Game traffic over UDP shows no remote address in Windows, so the
// ping covers the TCP connections only (many games keep one open to their server or lobby).
// FPS needs PresentMon (frame timing via ETW), which is optional and handled in fps.ts.

import { execFile } from "node:child_process";
import os from "node:os";
import { tcpLatency } from "./stats.ts";
import type { GameData } from "../shared/types.ts";
import { FpsMonitor } from "./fps.ts";

interface ProcInfo {
  pid: number;
  name: string;
  cpu: number; // total CPU seconds
  ram: number; // bytes
  remotes: { ip: string; port: number }[];
}

// One PowerShell call: the largest process under the game folder and its open TCP connections.
const SCRIPT = `
$dir = $env:SIDECAR_GAME_DIR
$p = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase) } | Sort-Object WorkingSetSize -Descending | Select-Object -First 1
if (-not $p) { '{}'; exit }
$gp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
$r = @(Get-NetTCPConnection -OwningProcess $p.ProcessId -State Established -ErrorAction SilentlyContinue | Where-Object { $_.RemoteAddress -notmatch '^(127\.|::1|0\.0\.0\.0)' } | ForEach-Object { @{ ip = $_.RemoteAddress; port = $_.RemotePort } })
@{ pid = $p.ProcessId; name = $p.Name; cpu = [double]$gp.TotalProcessorTime.TotalSeconds; ram = [double]$p.WorkingSetSize; remotes = $r } | ConvertTo-Json -Compress -Depth 4
`;

function probe(dir: string): Promise<ProcInfo | null> {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", SCRIPT],
      { windowsHide: true, timeout: 8000, env: { ...process.env, SIDECAR_GAME_DIR: dir } },
      (err, stdout) => {
        if (err) return resolve(null);
        try {
          const j = JSON.parse(stdout.trim() || "{}");
          if (!j.pid) return resolve(null);
          const remotes = Array.isArray(j.remotes) ? j.remotes : j.remotes ? [j.remotes] : [];
          resolve({ pid: j.pid, name: String(j.name || ""), cpu: Number(j.cpu) || 0, ram: Number(j.ram) || 0, remotes });
        } catch {
          resolve(null);
        }
      }
    );
  });
}

export class GameMonitor {
  private last: { pid: number; cpu: number; at: number } | null = null;
  private pingHistory: (number | null)[] = [];
  data: GameData | null = null;
  private fps = new FpsMonitor();

  async refresh(dir: string | null): Promise<GameData | null> {
    if (!dir) {
      this.fps.stop();
      this.last = null;
      this.pingHistory = [];
      this.data = null;
      return null;
    }
    const p = await probe(dir);
    if (!p) {
      this.fps.stop();
      this.data = null;
      return null;
    }
    const now = Date.now();
    let cpu: number | null = null;
    if (this.last && this.last.pid === p.pid && now > this.last.at) {
      cpu = Math.max(0, Math.min(100, ((p.cpu - this.last.cpu) / ((now - this.last.at) / 1000) / os.cpus().length) * 100));
    }
    if (!this.last || this.last.pid !== p.pid) this.pingHistory = [];
    this.last = { pid: p.pid, cpu: p.cpu, at: now };
    this.fps.track(p.pid);

    // Ping up to 3 distinct servers; the lowest is usually the game server or its relay.
    const seen = new Set<string>();
    const targets = p.remotes.filter((r) => !seen.has(r.ip) && seen.add(r.ip)).slice(0, 3);
    const pings = await Promise.all(targets.map((t) => tcpLatency(t.ip, t.port, 1500)));
    const ok = pings.filter((x): x is number => x !== null);
    const ping = ok.length ? Math.min(...ok) : null;
    if (targets.length) {
      this.pingHistory.push(ping);
      if (this.pingHistory.length > 60) this.pingHistory.shift();
    }
    const server = ping !== null ? targets[pings.indexOf(ping)] : targets[0];
    this.data = {
      process: p.name,
      cpu,
      ramGB: p.ram / 1024 ** 3,
      ping,
      pingHistory: this.pingHistory.slice(),
      server: server ? `${server.ip}:${server.port}` : "",
      connections: p.remotes.length,
      fps: this.fps.stats(),
      fpsStatus: this.fps.status,
      at: now,
    };
    return this.data;
  }
}
