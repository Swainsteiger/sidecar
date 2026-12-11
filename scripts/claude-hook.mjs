#!/usr/bin/env node
// Claude Code hook for Sidecar's "Claude is waiting" alerts. Standard library only.
// Notification events add an alert (permission request or waiting for input); activity in that
// session (a new prompt, a tool running, the session ending) clears it. State goes to
// ~/.sidecar/claude_alerts.json. Only the project folder name and Claude's notice text are stored.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let input = "";
try {
  input = fs.readFileSync(0, "utf8");
} catch {
  process.exit(0);
}
let ev;
try {
  ev = JSON.parse(input);
} catch {
  process.exit(0);
}

const file = path.join(os.homedir(), ".sidecar", "claude_alerts.json");
let state = { alerts: {} };
try {
  state = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!state.alerts || typeof state.alerts !== "object") state = { alerts: {} };
} catch {
  // first alert
}

const session = String(ev.session_id || "default");
const name = ev.hook_event_name;

if (name === "Notification") {
  const message = String(ev.message || "Claude needs your attention").slice(0, 160);
  const kind = /permission|approve|allow/i.test(message) || ev.notification_type === "permission_prompt" ? "permission" : "input";
  state.alerts[session] = {
    kind,
    message,
    project: ev.cwd ? path.basename(String(ev.cwd)) : "",
    at: Math.floor(Date.now() / 1000),
  };
} else if (["UserPromptSubmit", "PreToolUse", "PostToolUse", "SessionEnd", "Stop"].includes(name)) {
  if (!state.alerts[session]) process.exit(0);
  // A tool that runs after a permission prompt means it was answered.
  delete state.alerts[session];
} else {
  process.exit(0);
}

// Forget anything older than an hour.
const cutoff = Math.floor(Date.now() / 1000) - 3600;
for (const k of Object.keys(state.alerts)) if (state.alerts[k].at < cutoff) delete state.alerts[k];

try {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
} catch {
  // never block Claude Code over this
}
process.exit(0);
