// Time and number formatting. All times come from the PC (clock skew and UTC offsets in `clock`),
// because the Car Thing's own clock and time zone can't be trusted.

export const clock = {
  skew: 0,
  tz: [[0, -new Date().getTimezoneOffset()]] as [number, number][],
  h24: false,
};

export const now = () => Date.now() + clock.skew;

export function offsetMin(ms: number): number {
  let off = clock.tz[0][1];
  for (let i = 0; i < clock.tz.length; i++) {
    if (ms >= clock.tz[i][0]) off = clock.tz[i][1];
    else break;
  }
  return off;
}

// A Date whose UTC fields are the PC's local wall time. Read it with getUTC*().
export const wall = (ms: number) => new Date(ms + offsetMin(ms) * 60000);
export const dayKey = (ms: number) => Math.floor((ms + offsetMin(ms) * 60000) / 86400000);

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const pad2 = (n: number) => (n < 10 ? "0" : "") + n;

export function clockParts(ms: number): { hm: string; ampm: string } {
  const d = wall(ms);
  const h = d.getUTCHours();
  const m = pad2(d.getUTCMinutes());
  if (clock.h24) return { hm: `${pad2(h)}:${m}`, ampm: "" };
  return { hm: `${h % 12 || 12}:${m}`, ampm: h < 12 ? "AM" : "PM" };
}

export function fmtTime(ms: number): string {
  const p = clockParts(ms);
  return p.ampm ? `${p.hm} ${p.ampm}` : p.hm;
}

export function fmtHour(ms: number): string {
  const h = wall(ms).getUTCHours();
  if (clock.h24) return pad2(h);
  return `${h % 12 || 12}${h < 12 ? "a" : "p"}`;
}

export function fmtDate(ms: number): string {
  const d = wall(ms);
  return `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export function dayLabel(ms: number): string {
  const diff = dayKey(ms) - dayKey(now());
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  const d = wall(ms);
  return `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}`;
}

export function fmtCountdown(sec: number): string {
  if (sec <= 0) return "now";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${Math.max(1, m)}m`;
}

export function fmtAgo(epochS: number): string {
  const s = Math.max(0, now() / 1000 - epochS);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

export function fmtDuration(sec: number): string {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
}

export function fmtTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}K`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 2 : 1)}M`;
  return `${(n / 1e9).toFixed(2)}B`;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(n < 100 * 1024 ** 3 ? 1 : 0)} GB`;
}

export function fmtRate(bytesPerSec: number): string {
  const bits = bytesPerSec * 8;
  if (bits < 1e6) return `${(bits / 1e3).toFixed(0)} Kb/s`;
  if (bits < 1e9) return `${(bits / 1e6).toFixed(bits < 1e7 ? 1 : 0)} Mb/s`;
  return `${(bits / 1e9).toFixed(2)} Gb/s`;
}

export function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

export const round = (n: number) => Math.round(n);

// DeskHub colours limits by how much is used: green, then amber, then red.
export const levelClass = (pct: number) => (pct >= 80 ? "bad" : pct >= 50 ? "warn" : "good");
