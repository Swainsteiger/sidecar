// Reads the alerts written by scripts/claude-hook.mjs.

import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./config.ts";

export interface ClaudeAlert {
  kind: "permission" | "input";
  message: string;
  project: string;
  at: number; // epoch s
}

export function alertsFile() {
  return path.join(dataDir(), "claude_alerts.json");
}

export function readAlerts(raw: string | null, nowS = Date.now() / 1000): ClaudeAlert[] {
  if (!raw) return [];
  try {
    const j = JSON.parse(raw);
    const list: ClaudeAlert[] = Object.values(j.alerts || {}) as ClaudeAlert[];
    return list
      .filter((a) => a && typeof a.at === "number" && nowS - a.at < 30 * 60 && (a.kind === "permission" || a.kind === "input"))
      .sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

export function loadAlerts(): ClaudeAlert[] {
  try {
    return readAlerts(fs.readFileSync(alertsFile(), "utf8"));
  } catch {
    return [];
  }
}
