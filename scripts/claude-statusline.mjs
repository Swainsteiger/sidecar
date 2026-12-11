#!/usr/bin/env node
// Claude Code status line hook for Sidecar. Standard library only.
//
// Claude Code runs this after each prompt, passing session JSON on stdin. On Pro/Max plans that JSON
// includes rate_limits.five_hour and rate_limits.seven_day ({ used_percentage, resets_at }). This script
// saves just those numbers to ~/.sidecar/claude_status.json for the Car Thing, then prints the status line.
//
//   node claude-statusline.mjs                    prints the model name
//   node claude-statusline.mjs --wrap "<command>" runs your existing status line command and prints its output
//
// Install in ~/.claude/settings.json:
//   "statusLine": { "type": "command", "command": "node C:/Code/sidecar/scripts/claude-statusline.mjs" }

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function pickWindow(w) {
  if (!w || typeof w !== "object") return undefined;
  const pct = Number(w.used_percentage);
  const reset = Number(w.resets_at);
  if (!Number.isFinite(pct) || !Number.isFinite(reset)) return undefined;
  return { used_percentage: pct, resets_at: reset };
}

function saveLimits(data) {
  const rl = data && data.rate_limits;
  if (!rl) return;
  const out = {
    five_hour: pickWindow(rl.five_hour),
    seven_day: pickWindow(rl.seven_day),
    updated: Math.floor(Date.now() / 1000),
  };
  if (!out.five_hour && !out.seven_day) return;
  const dir = path.join(os.homedir(), ".sidecar");
  const file = path.join(dir, "claude_status.json");
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(out));
  fs.renameSync(tmp, file); // atomic, so Sidecar never reads half a file
}

const input = readStdin();
let data = null;
try {
  data = JSON.parse(input);
} catch {
  // Not JSON: nothing to save.
}

try {
  saveLimits(data);
} catch {
  // Never break the status line over this.
}

const wrapAt = process.argv.indexOf("--wrap");
if (wrapAt >= 0 && process.argv[wrapAt + 1]) {
  const r = spawnSync(process.argv[wrapAt + 1], { input, shell: true, encoding: "utf8", windowsHide: true, timeout: 5000 });
  process.stdout.write(r.stdout || "");
} else {
  const model = (data && data.model && (data.model.display_name || data.model.id)) || "Claude";
  process.stdout.write(model);
}
