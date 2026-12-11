// Claude Code usage: token counts from ~/.claude/projects/**/*.jsonl and plan limits saved by
// scripts/claude-statusline.mjs. Only token counts, model names and timestamps are kept; message
// text is never stored or sent anywhere.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ClaudeData, LimitWindow } from "../shared/types.ts";

const HOUR = 3600_000;
const BLOCK_MS = 5 * HOUR;
const KEEP_MS = 8 * 24 * HOUR;

export interface UsageEntry {
  ts: number; // epoch ms
  tokens: number; // input + output + cache creation + cache read
  output: number;
  model: string;
}

export function claudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
}

export function statusFile(): string {
  return path.join(os.homedir(), ".sidecar", "claude_status.json");
}

// Pull the usage fields out of one JSONL line, or null if it is not an assistant message with usage.
export function parseUsageLine(line: string): { key: string; entry: UsageEntry } | null {
  if (!line.includes('"assistant"') || !line.includes('"usage"')) return null;
  let j: any;
  try {
    j = JSON.parse(line);
  } catch {
    return null;
  }
  if (j?.type !== "assistant") return null;
  const msg = j.message;
  const u = msg?.usage;
  if (!u || typeof u !== "object") return null;
  const ts = Date.parse(j.timestamp);
  if (!isFinite(ts)) return null;
  const num = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : 0);
  const output = num(u.output_tokens);
  const tokens = num(u.input_tokens) + output + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens);
  const model = typeof msg.model === "string" ? msg.model : "";
  if (model === "<synthetic>") return null;
  const key = `${msg.id || j.uuid || ts}:${j.requestId || ""}`;
  return { key, entry: { ts, tokens, output, model } };
}

export function modelFamily(model: string): string {
  const m = /(fable|opus|sonnet|haiku)/i.exec(model);
  if (!m) return model ? "Other" : "Unknown";
  return m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
}

function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function floorHour(ms: number): number {
  return Math.floor(ms / HOUR) * HOUR;
}

// Turn deduped entries into the numbers the Car Thing shows.
export function summarize(entries: UsageEntry[], nowMs = Date.now()): Omit<ClaudeData, "found" | "limits" | "at"> {
  const sorted = entries.slice().sort((a, b) => a.ts - b.ts);
  const today0 = startOfLocalDay(nowMs);

  // Seven local days, oldest first. Walk dates rather than adding 24h so DST days line up.
  const dayStarts: number[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today0);
    d.setDate(d.getDate() - i);
    dayStarts.push(d.getTime());
  }
  const days = dayStarts.map(() => 0);

  const today = { tokens: 0, output: 0, messages: 0, lastHour: 0 };
  const byModel = new Map<string, number>();

  // 5-hour blocks: a block starts at the hour of the first message after the previous block ended.
  let blockStart: number | undefined;
  let blockTokens = 0;
  let blockMessages = 0;

  for (const e of sorted) {
    if (e.ts > nowMs + 60_000) continue;
    for (let i = 6; i >= 0; i--) {
      if (e.ts >= dayStarts[i]) {
        days[i] += e.tokens;
        break;
      }
    }
    if (e.ts >= today0) {
      today.tokens += e.tokens;
      today.output += e.output;
      today.messages += 1;
      if (e.ts >= nowMs - HOUR) today.lastHour += e.tokens;
      const fam = modelFamily(e.model);
      byModel.set(fam, (byModel.get(fam) || 0) + e.tokens);
    }
    if (blockStart === undefined || e.ts >= blockStart + BLOCK_MS) {
      blockStart = floorHour(e.ts);
      blockTokens = 0;
      blockMessages = 0;
    }
    blockTokens += e.tokens;
    blockMessages += 1;
  }

  const active = blockStart !== undefined && nowMs < blockStart + BLOCK_MS;
  const block: ClaudeData["block"] = active
    ? {
        active: true,
        start: Math.floor(blockStart! / 1000),
        reset: Math.floor((blockStart! + BLOCK_MS) / 1000),
        tokens: blockTokens,
        messages: blockMessages,
      }
    : { active: false };

  const models = [...byModel.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([name, tokens]) => ({ name, tokens }));

  const last = sorted.length ? sorted[sorted.length - 1].ts : 0;
  return { today, block, days, models, lastActive: Math.floor(last / 1000) };
}

// Plan limits written by the status line script. Windows whose reset time has passed are dropped.
export function readLimits(raw: string | null, nowMs = Date.now()): ClaudeData["limits"] {
  if (!raw) return {};
  let j: any;
  try {
    j = JSON.parse(raw);
  } catch {
    return {};
  }
  const win = (w: any): LimitWindow | undefined => {
    if (!w || typeof w !== "object") return undefined;
    const pct = Number(w.used_percentage);
    const reset = Number(w.resets_at);
    if (!isFinite(pct) || !isFinite(reset)) return undefined;
    if (reset * 1000 <= nowMs) return undefined;
    return { pct: Math.max(0, Math.min(100, pct)), reset };
  };
  const updated = Number(j.updated);
  return {
    fiveHour: win(j.five_hour),
    sevenDay: win(j.seven_day),
    updated: isFinite(updated) ? updated : undefined,
  };
}

interface FileState {
  offset: number;
  partial: string;
}

// Reads the JSONL logs incrementally: each file keeps a byte offset, so a refresh only reads new lines.
export class UsageTracker {
  private files = new Map<string, FileState>();
  private entries = new Map<string, UsageEntry>();
  private root: string;

  constructor(root = path.join(claudeDir(), "projects")) {
    this.root = root;
  }

  async refresh(nowMs = Date.now()): Promise<ClaudeData> {
    let found = true;
    let names: string[] = [];
    try {
      names = (await fs.promises.readdir(this.root, { recursive: true })) as string[];
    } catch {
      found = false;
    }

    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      const file = path.join(this.root, name);
      try {
        const st = await fs.promises.stat(file);
        let state = this.files.get(file);
        if (!state) {
          if (nowMs - st.mtimeMs > KEEP_MS) continue; // untouched for 8 days
          state = { offset: 0, partial: "" };
          this.files.set(file, state);
        }
        if (st.size < state.offset) state = { offset: 0, partial: "" }; // rewritten
        if (st.size === state.offset) continue;
        await this.readFrom(file, state, st.size);
        this.files.set(file, state);
      } catch {
        // The file may be mid-write or deleted; try again next time.
      }
    }

    // Forget old entries so memory stays flat.
    const cutoff = nowMs - KEEP_MS;
    for (const [k, e] of this.entries) if (e.ts < cutoff) this.entries.delete(k);

    let limitsRaw: string | null = null;
    try {
      limitsRaw = await fs.promises.readFile(statusFile(), "utf8");
    } catch {
      // The status line hook is not installed yet.
    }

    return {
      found,
      limits: readLimits(limitsRaw, nowMs),
      ...summarize([...this.entries.values()], nowMs),
      at: nowMs,
    };
  }

  private async readFrom(file: string, state: FileState, size: number) {
    const fh = await fs.promises.open(file, "r");
    try {
      const CHUNK = 1 << 20;
      const buf = Buffer.alloc(CHUNK);
      let pos = state.offset;
      let carry = Buffer.from(state.partial, "utf8");
      while (pos < size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, size - pos), pos);
        if (!bytesRead) break;
        pos += bytesRead;
        const data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : Buffer.from(buf.subarray(0, bytesRead));
        const lastNl = data.lastIndexOf(10);
        if (lastNl < 0) {
          carry = data;
          continue;
        }
        const text = data.subarray(0, lastNl).toString("utf8");
        carry = Buffer.from(data.subarray(lastNl + 1));
        for (const line of text.split("\n")) {
          const hit = parseUsageLine(line);
          if (hit) this.entries.set(hit.key, hit.entry); // same id + request seen again: keep the latest
        }
      }
      state.offset = pos;
      // Hold an unfinished last line until the rest of it is written; cap it in case a line never ends.
      state.partial = carry.length > 8 << 20 ? "" : carry.toString("utf8");
    } finally {
      await fh.close();
    }
  }
}
