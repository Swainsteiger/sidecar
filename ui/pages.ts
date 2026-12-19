// Page renderers. Each returns HTML for the content area (left of the knob, right of the rail).
// Anything the knob can select carries data-f="<action>": open:<page>, media:<cmd>, tile:<n>,
// steam:<id>, speedtest, or row (scroll-only items such as calendar events).

import type { CalEvent, PageId, Payloads } from "../shared/types";
import { icons, weatherIcon, weatherText } from "./icons";
import {
  DAYS,
  clockParts,
  dayKey,
  dayLabel,
  esc,
  fmtAgo,
  fmtBytes,
  fmtCountdown,
  fmtDate,
  fmtDuration,
  fmtHour,
  fmtRate,
  fmtTime,
  fmtTokens,
  levelClass,
  now,
  offsetMin,
  round,
  wall,
} from "./format";

export interface View {
  data: Partial<Payloads>;
  pages: PageId[];
  cpuHist: number[];
  gpuHist: (number | null)[];
}

export const PAGE_META: Record<PageId, { label: string; icon: string }> = {
  home: { label: "Home", icon: icons.home },
  pc: { label: "PC", icon: icons.cpu },
  claude: { label: "Claude", icon: icons.spark },
  calendar: { label: "Calendar", icon: icons.calendar },
  weather: { label: "Weather", icon: icons.partlyDay },
  media: { label: "Media", icon: icons.music },
  network: { label: "Network", icon: icons.wifi },
  shortcuts: { label: "Shortcuts", icon: icons.grid },
  steam: { label: "Steam", icon: icons.gamepad },
  github: { label: "GitHub", icon: icons.github },
  discord: { label: "Discord", icon: icons.discord },
};

// ---------- building blocks ----------

const clampPct = (p: number) => Math.max(0, Math.min(100, p));

export function bar(pct: number, cls: string, thin = false): string {
  return `<div class="bar${thin ? " thin" : ""}"><div class="fill ${cls}" style="width:${clampPct(pct).toFixed(1)}%"></div></div>`;
}

function caption(text: string, extra = ""): string {
  return `<div class="cap">${esc(text)}${extra}</div>`;
}

function empty(icon: string, title: string, hint = ""): string {
  return `<div class="empty"><div class="empty-icon">${icon}</div><div class="empty-title">${esc(title)}</div>${hint ? `<div class="empty-hint">${esc(hint)}</div>` : ""}</div>`;
}

function ring(pct: number | null, cls: string, label: string, value: string, sub = ""): string {
  const r = 30;
  const c = 2 * Math.PI * r;
  const p = pct === null ? 0 : clampPct(pct);
  return `<div class="gauge">
    <svg viewBox="0 0 72 72"><circle cx="36" cy="36" r="${r}" class="g-track"/><circle cx="36" cy="36" r="${r}" class="g-val ${cls}" stroke-dasharray="${((p / 100) * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 36 36)"/></svg>
    <div class="g-center"><div class="g-value num">${value}</div></div>
    <div class="g-label">${label}</div>${sub ? `<div class="g-sub num">${sub}</div>` : ""}
  </div>`;
}

// Line chart for 0-100 series (or a max), with an area under the first series.
function chart(series: { values: (number | null)[]; cls: string }[], max = 100, points = 60): string {
  const lines = series
    .map((s, si) => {
      const vals = s.values.slice(-points);
      const offset = points - vals.length;
      const pts: string[] = [];
      vals.forEach((v, i) => {
        if (v === null || v === undefined) return;
        const x = ((offset + i) / (points - 1)) * 100;
        const y = 40 - (Math.max(0, Math.min(max, v)) / max) * 38 - 1;
        pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      });
      if (pts.length < 2) return "";
      const area = si === 0 ? `<polygon points="${pts[0].split(",")[0]},40 ${pts.join(" ")} ${pts[pts.length - 1].split(",")[0]},40" class="area ${s.cls}"/>` : "";
      return `${area}<polyline points="${pts.join(" ")}" class="line ${s.cls}" vector-effect="non-scaling-stroke"/>`;
    })
    .join("");
  return `<svg class="chart" viewBox="0 0 100 40" preserveAspectRatio="none"><line x1="0" y1="20" x2="100" y2="20" class="grid-line" vector-effect="non-scaling-stroke"/>${lines}</svg>`;
}

function fresh<T extends { at: number }>(d: T | null | undefined, maxAgeMs: number): T | null {
  return d && Date.now() - d.at < maxAgeMs ? d : null;
}

// ---------- Home ----------

function nextEvent(v: View): CalEvent | null {
  const c = v.data.calendar;
  if (!c) return null;
  const t = now() / 1000;
  return c.events.filter((e) => e.end > t && !e.allDay)[0] || c.events.filter((e) => e.end > t)[0] || null;
}

function eventWhen(e: CalEvent): string {
  const t = now() / 1000;
  if (e.allDay) return `${dayLabel(e.start * 1000)} · all day`;
  if (e.start <= t) return `Now · until ${fmtTime(e.end * 1000)}`;
  return `${dayLabel(e.start * 1000)} ${fmtTime(e.start * 1000)} · in ${fmtCountdown(e.start - t)}`;
}

function limitMini(label: string, w: { pct: number; reset: number } | undefined): string {
  if (!w) return `<div class="lm"><div class="lm-head"><span>${label}</span><span class="muted num">–</span></div>${bar(0, "good", true)}</div>`;
  return `<div class="lm"><div class="lm-head"><span>${label}</span><span class="num ${levelClass(w.pct)}-t">${round(w.pct)}%</span></div>${bar(w.pct, levelClass(w.pct), true)}<div class="lm-sub muted">resets in ${fmtCountdown(w.reset - now() / 1000)}</div></div>`;
}

function homeNetwork(v: View): string {
  const n = v.data.network;
  const body = n
    ? `<div class="hn"><span class="dot ${n.online ? "good" : "bad"}"></span><span class="hn-lat num">${n.latency !== null ? round(n.latency) : "–"}<small> ms</small></span></div>
       <div class="hn-rates num"><span class="down-t">${icons.down}${fmtRate(n.down)}</span><span class="up-t">${icons.up}${fmtRate(n.up)}</span></div>`
    : `<div class="muted">Measuring…</div>`;
  return `<div class="card w-next" data-f="open:network">${caption("Network")}${body}</div>`;
}

export function pageHome(v: View): string {
  const c = clockParts(now());
  const cl = v.data.claude;
  const alerts = v.data.alerts || [];
  const s = fresh(v.data.stats, 20000);
  const w = v.data.weather;
  const m = v.data.media;
  const ev = nextEvent(v);

  let claude: string;
  if (alerts.length) {
    const a = alerts[0];
    claude = `<div class="alert-card ${a.kind}"><div class="ac-icon">${a.kind === "permission" ? icons.lock : icons.spark}</div><div class="ac-text"><div class="ac-title">${a.kind === "permission" ? "Claude needs permission" : "Claude is waiting"}</div><div class="ac-sub">${esc(a.project || "Claude Code")} · ${esc(a.message)}</div></div></div>`;
  } else if (cl && (cl.limits.fiveHour || cl.limits.sevenDay)) {
    claude = limitMini("5-hour", cl.limits.fiveHour) + limitMini("Weekly", cl.limits.sevenDay);
  } else if (cl) {
    claude = `<div class="big-num num">${fmtTokens(cl.today.tokens)}</div><div class="muted">tokens today · ${cl.today.messages} messages</div>${
      cl.block.active ? `<div class="lm-sub muted">block resets in ${fmtCountdown((cl.block.reset || 0) - now() / 1000)}</div>` : ""
    }`;
  } else claude = `<div class="muted">Reading usage…</div>`;

  const weather =
    w && w.now.code >= 0
      ? `<div class="hw"><span class="hw-icon">${weatherIcon(w.now.code, w.now.isDay)}</span><span class="hw-temp num">${round(w.now.temp)}°</span><span class="hw-text"><span>${weatherText(w.now.code)}</span><span class="muted">H ${w.daily[0] ? round(w.daily[0].hi) : "–"}° · L ${w.daily[0] ? round(w.daily[0].lo) : "–"}°</span></span></div>`
      : `<div class="muted">${w === null ? "Set a city in settings" : "…"}</div>`;

  const media = m
    ? `<div class="hm">${m.artVersion ? `<img class="hm-art" src="/art?v=${m.artVersion}">` : `<div class="hm-art ph">${icons.music}</div>`}<div class="hm-text"><div class="hm-title">${esc(m.title)}</div><div class="muted ell">${esc(m.artist)}</div><div class="hm-state ${m.playing ? "on" : ""}">${m.playing ? icons.play : icons.pause}<span>${esc(m.app)}</span></div></div></div>`
    : `<div class="muted">Nothing playing</div>`;

  const gpu = s && s.gpu;
  const pc = s
    ? [
        ["CPU", s.cpu, "cpu", `${round(s.cpu)}%`],
        ["GPU", gpu ? gpu.util : 0, "gpu", gpu ? `${round(gpu.util)}% · ${round(gpu.temp)}°` : "–"],
        ["RAM", (s.ramUsed / s.ramTotal) * 100, "ram", `${s.ramUsed.toFixed(1)} GB`],
      ]
        .map(([l, p, cls, val]) => `<div class="pcm"><span class="pcm-l">${l}</span>${bar(p as number, cls as string, true)}<span class="pcm-v num">${val}</span></div>`)
        .join("")
    : `<div class="muted">Waiting for stats…</div>`;

  const next = ev
    ? `<div class="un"><div class="un-bar"></div><div class="un-text"><div class="un-title">${esc(ev.title)}</div><div class="muted ell">${eventWhen(ev)}</div></div></div>`
    : `<div class="muted">${v.data.calendar && v.data.calendar.configured ? "No more events" : "Add a calendar in settings"}</div>`;

  return `<div class="home">
    <div class="topbar"><div class="tb-time num" data-bright>${c.hm}${c.ampm ? `<span class="tb-ampm">${c.ampm}</span>` : ""}</div><div class="tb-date">${fmtDate(now())}</div></div>
    <div class="home-grid">
      <div class="card w-claude" data-f="open:claude">${caption("Claude")}${claude}</div>
      <div class="card w-weather" data-f="open:weather">${caption("Weather", w && w.place ? ` <span class="cap-sub">${esc(w.place)}</span>` : "")}${weather}</div>
      ${v.pages.indexOf("calendar") >= 0 ? `<div class="card w-next" data-f="open:calendar">${caption("Up next")}${next}</div>` : homeNetwork(v)}
      <div class="card w-media" data-f="open:media">${caption("Now playing")}${media}</div>
      <div class="card w-pc" data-f="open:pc">${caption("PC")}${pc}</div>
    </div>
  </div>`;
}

// ---------- PC ----------

export function pagePC(v: View): string {
  const s = fresh(v.data.stats, 20000);
  if (!s) return empty(icons.cpu, "Waiting for PC stats…");
  const g = s.gpu;
  const n = v.data.network;
  const ramPct = (s.ramUsed / s.ramTotal) * 100;
  return `<div class="pc">
    <div class="gauges card">
      ${ring(s.cpu, "cpu", "CPU", `${round(s.cpu)}<small>%</small>`, esc(s.cpuName.replace(/^AMD |^Intel /, "")))}
      ${ring(g ? g.util : null, "gpu", "GPU", g ? `${round(g.util)}<small>%</small>` : "–", g ? esc(g.name) : "no NVIDIA GPU")}
      ${ring(ramPct, "ram", "RAM", `${round(ramPct)}<small>%</small>`, `${s.ramUsed.toFixed(1)} / ${round(s.ramTotal)} GB`)}
      ${ring(g ? (g.vramUsed / g.vramTotal) * 100 : null, "gpu2", "VRAM", g ? `${round((g.vramUsed / g.vramTotal) * 100)}<small>%</small>` : "–", g ? `${g.vramUsed.toFixed(1)} / ${round(g.vramTotal)} GB` : "")}
    </div>
    <div class="pc-row">
      <div class="card pc-chart">${caption("Last minute", ` <span class="legend"><i class="cpu-bg"></i>CPU <i class="gpu-bg"></i>GPU</span>`)}${chart([
        { values: v.cpuHist, cls: "cpu" },
        { values: v.gpuHist, cls: "gpu" },
      ])}</div>
      <div class="pc-side">
        <div class="card mini"><div class="mini-l">${icons.temp}GPU temp</div><div class="mini-v num ${g && g.temp >= 80 ? "bad-t" : ""}">${g ? `${round(g.temp)}°C` : "–"}</div><div class="mini-s muted num">${g && g.power !== undefined ? `${round(g.power)} W` : ""}</div></div>
        <div class="card mini"><div class="mini-l">${icons.disk}Disk C:</div><div class="mini-v num">${s.disk !== undefined ? `${round(s.disk)}%` : "–"}</div>${bar(s.disk || 0, "disk", true)}</div>
        <div class="card mini"><div class="mini-l">${icons.wifi}Network</div><div class="mini-v num sm"><span class="down-t">${icons.down}${n ? fmtRate(n.down) : "–"}</span></div><div class="mini-s num"><span class="up-t">${icons.up}${n ? fmtRate(n.up) : "–"}</span></div></div>
      </div>
    </div>
  </div>`;
}

// ---------- Claude ----------

function limitCard(label: string, w: { pct: number; reset: number } | undefined, updated: number | undefined, fallback: string): string {
  if (!w) return `<div class="card lc">${caption(label)}<div class="lc-pct num muted">–</div>${bar(0, "good")}<div class="lc-sub muted">${fallback}</div></div>`;
  const stale = updated && now() / 1000 - updated > 600 ? `<div class="lc-asof">as of ${fmtTime(updated * 1000)}</div>` : "";
  return `<div class="card lc">${caption(label)}<div class="lc-pct num ${levelClass(w.pct)}-t">${round(w.pct)}<small>%</small></div>${bar(w.pct, levelClass(w.pct))}<div class="lc-sub">${icons.clock} resets in ${fmtCountdown(w.reset - now() / 1000)}</div>${stale}</div>`;
}

export function pageClaude(v: View): string {
  const c = v.data.claude;
  if (!c) return empty(icons.spark, "Reading Claude Code usage…");
  if (!c.found) return empty(icons.spark, "No Claude Code data on this PC", "Sidecar reads ~/.claude/projects.");
  const alerts = v.data.alerts || [];
  const has = !!(c.limits.fiveHour || c.limits.sevenDay);
  const max = Math.max(1, ...c.days);
  const today = dayKey(now());
  const bars = c.days
    .map((val, i) => {
      const letter = DAYS[new Date((today - (c.days.length - 1 - i)) * 86400000 + 43200000).getUTCDay()].charAt(0);
      const h = val > 0 ? Math.max(4, (val / max) * 100) : 0;
      return `<div class="db"><div class="db-val num">${val ? fmtTokens(val) : ""}</div><div class="db-track"><div class="db-fill ${i === c.days.length - 1 ? "today" : ""}" style="height:${h.toFixed(1)}%"></div></div><div class="db-l">${letter}</div></div>`;
    })
    .join("");
  const total = c.models.reduce((a, m) => a + m.tokens, 0) || 1;
  const models = c.models.length
    ? c.models.map((m) => `<div class="mdl"><div class="mdl-head"><span>${esc(m.name)}</span><span class="num muted">${fmtTokens(m.tokens)}</span></div>${bar((m.tokens / total) * 100, "accent", true)}</div>`).join("")
    : `<div class="muted">No messages yet today</div>`;
  const alert = alerts.length
    ? `<div class="alert-card ${alerts[0].kind} slim"><div class="ac-icon">${alerts[0].kind === "permission" ? icons.lock : icons.spark}</div><div class="ac-text"><div class="ac-title">${alerts[0].kind === "permission" ? "Needs permission" : "Waiting for you"} · ${esc(alerts[0].project)}</div><div class="ac-sub">${esc(alerts[0].message)}</div></div></div>`
    : "";
  const blockNote = c.block.active ? `block resets in ${fmtCountdown((c.block.reset || 0) - now() / 1000)}` : "no active block";
  return `<div class="claude">
    <div class="claude-top">
      ${limitCard("5-hour limit", c.limits.fiveHour, c.limits.updated, has ? "window reset" : blockNote)}
      ${limitCard("Weekly limit", c.limits.sevenDay, c.limits.updated, has ? "window reset" : "run Claude Code in a terminal")}
      <div class="card lc today">${caption("Today")}
        <div class="td"><span class="muted">Tokens</span><span class="num">${fmtTokens(c.today.tokens)}</span></div>
        <div class="td"><span class="muted">Output</span><span class="num">${fmtTokens(c.today.output)}</span></div>
        <div class="td"><span class="muted">Messages</span><span class="num">${c.today.messages}</span></div>
        <div class="td"><span class="muted">Last hour</span><span class="num">${fmtTokens(c.today.lastHour || 0)}</span></div>
      </div>
    </div>
    ${alert}
    <div class="claude-bottom">
      <div class="card days">${caption("Last 7 days", ` <span class="cap-sub">peak ${fmtTokens(max)}</span>`)}<div class="db-row">${bars}</div></div>
      <div class="card models">${caption("Models today")}${models}</div>
    </div>
  </div>`;
}

// ---------- Calendar ----------

const CAL_COLORS = ["c0", "c1", "c2", "c3", "c4"];

export function pageCalendar(v: View): string {
  const c = v.data.calendar;
  if (!c) return empty(icons.calendar, "Loading calendar…");
  if (!c.configured) return empty(icons.calendar, "No calendars yet", "Add ICS links on the settings page: http://127.0.0.1:8891/settings");
  const t = now() / 1000;
  const events = c.events.filter((e) => e.end > t).slice(0, 16);
  if (!events.length) return empty(icons.calendar, "No more events", c.error || "");
  const cals: string[] = [];
  const color = (e: CalEvent) => {
    if (cals.indexOf(e.cal) < 0) cals.push(e.cal);
    return CAL_COLORS[cals.indexOf(e.cal) % CAL_COLORS.length];
  };
  const first = events[0];
  let html = `<div class="card upnext" data-f="row"><div class="cap">Up next</div><div class="un big"><div class="un-bar ${color(first)}"></div><div class="un-text"><div class="un-title">${esc(first.title)}</div><div class="muted ell">${eventWhen(first)}${first.loc ? ` · ${esc(first.loc)}` : ""}</div></div></div></div>`;
  let lastKey = -1;
  for (const e of events.slice(1)) {
    const key = Math.max(dayKey((e.allDay ? e.start * 1000 + 43200000 : e.start * 1000)), dayKey(now()));
    if (key !== lastKey) {
      lastKey = key;
      html += `<div class="cal-day">${dayLabel(key * 86400000 + 43200000 - offsetMin(key * 86400000) * 60000)}</div>`;
    }
    const on = e.start <= t && !e.allDay;
    html += `<div class="cal-ev${on ? " on" : ""}" data-f="row"><span class="cal-bar ${color(e)}"></span><span class="cal-time num">${e.allDay ? "All day" : on ? "Now" : fmtTime(e.start * 1000)}</span><span class="cal-text"><span class="cal-title">${esc(e.title)}</span><span class="cal-sub muted">${esc([e.allDay ? "" : `until ${fmtTime(e.end * 1000)}`, e.loc].filter(Boolean).join(" · "))}</span></span></div>`;
  }
  if (c.events.filter((e) => e.end > t).length <= 16) html += `<div class="cal-end muted">No more events</div>`;
  if (c.error) html += `<div class="cal-error">${esc(c.error)}</div>`;
  return `<div class="calendar" data-scroll>${html}</div>`;
}

// ---------- Weather ----------

function isDayHour(t: number): boolean {
  const h = wall(t * 1000).getUTCHours();
  return h >= 7 && h < 19;
}

export function pageWeather(v: View): string {
  const w = v.data.weather;
  if (w === undefined) return empty(icons.cloud, "Loading weather…");
  if (w === null) return empty(icons.pin, "Set your city", "On the settings page: http://127.0.0.1:8891/settings");
  if (w.now.code < 0) return empty(icons.alert, "Weather unavailable", w.error || "");
  const windUnit = w.units === "imperial" ? "mph" : "km/h";
  const hours = w.hourly
    .filter((_, i) => i % 2 === 0)
    .slice(0, 12)
    .map(
      (h, i) =>
        `<div class="hour"><div class="muted">${i === 0 ? "Now" : fmtHour(h.t * 1000)}</div><div class="hour-icon">${weatherIcon(h.code, isDayHour(h.t))}</div><div class="num">${round(h.temp)}°</div><div class="precip num">${h.precip >= 20 ? `${round(h.precip)}%` : ""}</div></div>`
    )
    .join("");
  const days = w.daily
    .slice(0, 6)
    .map((d, i) => {
      const name = i === 0 ? "Today" : DAYS[wall(d.t * 1000 + 43200000).getUTCDay()].slice(0, 3);
      return `<div class="day"><div class="day-name">${name}</div><div class="day-icon">${weatherIcon(d.code)}</div><div class="num"><b>${round(d.hi)}°</b> <span class="muted">${round(d.lo)}°</span></div><div class="precip num">${d.precip >= 20 ? `${round(d.precip)}%` : ""}</div></div>`;
    })
    .join("");
  const today = w.daily[0];
  return `<div class="weather">
    <div class="card w-now">
      <div class="w-main"><span class="w-icon">${weatherIcon(w.now.code, w.now.isDay)}</span><span class="w-temp num">${round(w.now.temp)}°</span></div>
      <div class="w-side">
        <div class="w-desc">${weatherText(w.now.code)}</div>
        <div class="muted num">${today ? `H ${round(today.hi)}° · L ${round(today.lo)}° · ` : ""}feels ${round(w.now.feels)}°</div>
        <div class="muted num w-meta"><span>${icons.wind}${round(w.now.wind)} ${windUnit}</span><span>${icons.drop}${round(w.now.humidity)}%</span></div>
        <div class="muted w-place">${icons.pin}${esc(w.place)}${w.error ? " · offline" : ""}</div>
      </div>
    </div>
    <div class="card w-hours">${caption("Next 24 hours")}<div class="hours">${hours}</div></div>
    <div class="days6">${days}</div>
  </div>`;
}

// ---------- Media ----------

export function pageMedia(v: View, posNow: number | null): string {
  const m = v.data.media;
  const a = v.data.audio;
  // The volume buttons change the music app's own volume (Volume Mixer) while one is playing, so the
  // music can go down under Discord; the knob changes the PC's volume on this page (ui/main.ts).
  // With no music app, the buttons change the PC's volume.
  const mv = m && a && a.musicVolume !== null && a.musicVolume !== undefined ? a.musicVolume : null;
  const music = mv !== null;
  const lvl = music ? mv : a && a.volume !== null ? a.volume : null;
  const toggles = `<div class="m-toggles">
    <div class="tg" data-f="media:startmusic">${icons.shuffle}<span>Shuffle all</span></div>
    <div class="tg${a && a.micMuted ? " lit bad" : ""}" data-f="media:micmute">${a && a.micMuted ? icons.micmute : icons.mic}<span>${a && a.micMuted ? "Mic off" : "Mic on"}</span></div>
    <div class="tg${a && a.spkMuted ? " lit bad" : ""}" data-f="media:mute">${a && a.spkMuted ? icons.mute : icons.speaker}<span>${a && a.spkMuted ? "Muted" : "Sound"}</span></div>
    <div class="tg" data-f="media:${music ? "musicdown" : "voldown"}">${icons.voldown}<span>${music ? "Music −" : "Vol −"}</span></div>
    <div class="tg vol"><span class="num">${lvl !== null ? `${lvl}%` : "–"}</span>${bar(lvl !== null ? lvl : 0, "accent", true)}<span class="vl">${music ? "Music" : "PC"}${music && a && a.volume !== null ? ` · PC ${a.volume}%` : ""}</span></div>
    <div class="tg" data-f="media:${music ? "musicup" : "volup"}">${icons.volup}<span>${music ? "Music +" : "Vol +"}</span></div>
  </div>`;
  if (!m) {
    return `<div class="media">
      <div class="card m-now idle"><div class="m-art ph">${icons.music}</div><div class="m-info"><div class="m-title muted">Nothing playing</div><div class="muted">Play your whole Apple Music library on shuffle.</div>
      <div class="m-ctrl"><div class="m-start" data-f="media:startmusic">${icons.play}<span>Start playing</span></div></div></div></div>
      ${toggles}
    </div>`;
  }
  const pos = posNow !== null ? posNow : m.pos;
  const pct = m.dur > 0 ? (pos / m.dur) * 100 : 0;
  return `<div class="media">
    <div class="card m-now">
      ${m.artVersion ? `<img class="m-art" src="/art?v=${m.artVersion}">` : `<div class="m-art ph">${icons.music}</div>`}
      <div class="m-info">
        <div class="m-app muted">${esc(m.app)}</div>
        <div class="m-title">${esc(m.title)}</div>
        <div class="m-artist">${esc(m.artist)}</div>
        <div class="m-album muted">${esc(m.album)}</div>
        <div class="m-seek">${m.dur > 0 ? `<span class="num muted" data-pos>${fmtDuration(pos)}</span>${bar(pct, "accent", true)}<span class="num muted">${fmtDuration(m.dur)}</span>` : ""}</div>
        <div class="m-ctrl">${m.shuffle === null || m.shuffle === undefined ? "" : `<div class="mc sm${m.shuffle ? " lit" : ""}" data-f="media:shuffle">${icons.shuffle}</div>`}<div class="mc" data-f="media:prev">${icons.prev}</div><div class="mc play" data-f="media:playpause">${m.playing ? icons.pause : icons.play}</div><div class="mc" data-f="media:next">${icons.next}</div></div>
      </div>
    </div>
    ${toggles}
  </div>`;
}

// ---------- Network ----------

export function pageNetwork(v: View): string {
  const n = v.data.network;
  if (!n) return empty(icons.wifi, "Measuring…");
  const st = n.speedtest;
  const speed = st.running
    ? `<div class="st-v num">…</div><div class="muted">testing</div>`
    : st.mbps !== undefined
      ? `<div class="st-v num">${st.mbps.toFixed(st.mbps < 100 ? 1 : 0)}<small> Mb/s</small></div><div class="muted">${fmtAgo(st.at || 0)}</div>`
      : st.error
        ? `<div class="st-v bad-t">Failed</div><div class="muted ell">${esc(st.error)}</div>`
        : `<div class="st-v muted">–</div><div class="muted">about 25 MB</div>`;
  const maxLat = Math.max(50, ...n.history.filter((x): x is number => x !== null)) * 1.15;
  return `<div class="network">
    <div class="net-top">
      <div class="card net-status">${caption("Internet")}<div class="ns-main"><span class="dot ${n.online ? "good" : "bad"}"></span><span class="ns-lat num">${n.latency !== null ? round(n.latency) : "–"}<small> ms</small></span></div>
        <div class="ns-row"><span class="muted">Jitter</span><span class="num">${n.jitter !== null ? `${n.jitter.toFixed(1)} ms` : "–"}</span></div>
        <div class="ns-row"><span class="muted">Loss</span><span class="num ${n.loss > 0 ? "warn-t" : ""}">${round(n.loss)}%</span></div>
        <div class="ns-row"><span class="muted">${n.online ? "Up for" : "Down since"}</span><span class="num">${n.online ? fmtCountdown(n.uptime) : n.lastDrop ? fmtTime(n.lastDrop * 1000) : "–"}</span></div>
      </div>
      <div class="card net-chart">${caption("Latency", ` <span class="cap-sub">last 2 min</span>`)}${chart([{ values: n.history, cls: "net" }], maxLat)}</div>
    </div>
    <div class="net-bottom">
      <div class="card mini"><div class="mini-l"><span class="down-t">${icons.down}</span>Download</div><div class="mini-v num sm">${fmtRate(n.down)}</div><div class="mini-s muted num">today ${fmtBytes(n.todayDown)}</div></div>
      <div class="card mini"><div class="mini-l"><span class="up-t">${icons.up}</span>Upload</div><div class="mini-v num sm">${fmtRate(n.up)}</div><div class="mini-s muted num">today ${fmtBytes(n.todayUp)}</div></div>
      <div class="card mini"><div class="mini-l">${icons.calendar}This month</div><div class="mini-v num sm">${fmtBytes(n.monthDown + n.monthUp)}</div><div class="mini-s muted num">${icons.down}${fmtBytes(n.monthDown)} ${icons.up}${fmtBytes(n.monthUp)}</div></div>
      <div class="card mini st${st.running ? " busy" : ""}" data-f="speedtest"><div class="mini-l">${icons.bolt}Speed test</div>${speed}</div>
    </div>
  </div>`;
}

// ---------- Shortcuts ----------

export function pageShortcuts(v: View, running: number): string {
  const tiles = v.data.shortcuts || [];
  const a = v.data.audio;
  const used = tiles.map((t, i) => ({ t, i })).filter((x) => x.t.label);
  if (!used.length) return empty(icons.grid, "No shortcuts", "Add some on the settings page.");
  // Fewer tiles get bigger: pick the column count that fills the space best.
  const n = used.length;
  const cols = n <= 3 ? n : n === 4 ? 2 : n <= 6 ? 3 : n <= 8 ? 4 : n <= 10 ? 5 : 4;
  const rows = Math.ceil(n / cols);
  const cells = used
    .map(({ t, i }) => {
      const lit = (t.kind === "micmute" && a && a.micMuted) || (t.kind === "mute" && a && a.spkMuted);
      const icon = t.kind === "micmute" ? (lit ? icons.micmute : icons.mic) : (icons as Record<string, string>)[t.kind] || icons.run;
      return `<div class="sc${lit ? " lit" : ""}${running === i ? " busy" : ""}" data-f="tile:${i}"><div class="sc-icon">${icon}</div><div class="sc-label">${esc(t.label)}</div></div>`;
    })
    .join("");
  return `<div class="shortcuts rows${rows} cols${cols}">${cells}</div>`;
}

// ---------- Discord ----------

function dcAvatar(id: string, name: string, has: boolean, cls = "dc-av"): string {
  const initial = esc((name.trim()[0] || "?").toUpperCase());
  return `<div class="${cls}"><span>${initial}</span>${has ? `<img src="/discord/avatar/${esc(id)}" onerror="this.parentNode.removeChild(this)">` : ""}</div>`;
}

export function pageDiscord(v: View): string {
  const d = v.data.discord;
  if (!d || d.status === "setup") return empty(icons.discord, "Set up Discord", "Open Sidecar's settings on the PC and follow the Discord steps.");
  if (d.status === "connect") return empty(icons.discord, "Connect Discord", d.message || "Press Connect in Sidecar's settings on the PC.");
  if (d.status === "waiting") return empty(icons.discord, "Approve in Discord", "Discord on your PC is asking to let Sidecar in. Press Authorize there.");
  if (d.status === "closed") return empty(icons.discord, "Discord isn't running", "Start Discord on the PC; this page connects by itself.");
  if (d.status === "error") return empty(icons.alert, "Discord problem", d.message || "Check Sidecar's settings on the PC.");
  const ch = d.channel;
  const head = `<div class="card dc-head">
      <div class="dc-title">${icons.discord}<div class="dc-tt"><div class="dc-ch">${ch ? esc(ch.name) : "Not in a voice channel"}</div>
        <div class="dc-g">${ch ? `${esc(ch.guild || "Direct call")} · ${d.members.length} in voice` : "Join one in Discord and it shows here"}</div></div></div>
      <div class="dc-btn${d.mute ? " on" : ""}" data-f="dc:mute">${d.mute ? icons.micmute : icons.mic}</div>
      <div class="dc-btn${d.deaf ? " on" : ""}" data-f="dc:deaf">${d.deaf ? icons.deaf : icons.headphones}</div>
    </div>`;
  if (!ch) return `<div class="dc">${head}<div class="dc-none">${empty(icons.headphones, "Nobody to show", "Your voice channel, the people in it and its chat appear here.")}</div></div>`;
  const people = d.members
    .map((m) => {
      const state = m.deaf ? icons.deaf : m.muted ? icons.micmute : "";
      const vol = m.me ? "You" : m.localMute ? "Muted" : `${m.volume}%`;
      return `<div class="dc-row${m.speaking ? " talk" : ""}${m.localMute ? " lmute" : ""}" data-f="${m.me ? "row" : "dvol:" + esc(m.id)}">
        ${dcAvatar(m.id, m.name, m.avatar)}
        <div class="dc-who"><div class="dc-name">${esc(m.name)}${m.bot ? '<span class="dc-bot">BOT</span>' : ""}</div></div>
        <span class="dc-state">${state}</span><span class="dc-vol num">${vol}</span></div>`;
    })
    .join("");
  const msgs = !d.chat
    ? `<div class="muted dc-nochat">Chat needs the "messages.read" permission: press Connect again in settings.</div>`
    : d.messages.length
    ? d.messages
        .map(
          (m) => `<div class="dc-msg">${dcAvatar(m.authorId, m.author, m.avatar, "dc-mav")}<div class="dc-mb"><div class="dc-mh"><b>${esc(m.author)}</b>${m.bot ? '<span class="dc-bot">BOT</span>' : ""}<span>${fmtTime(m.at)}</span></div><div class="dc-mt">${esc(m.text)}</div></div></div>`
        )
        .join("")
    : `<div class="muted dc-nochat">No messages in this channel's chat yet.</div>`;
  return `<div class="dc">${head}<div class="dc-body">
      <div class="card dc-people" data-scroll>${people}</div>
      <div class="card dc-chat">${caption("Chat")}<div class="dc-msgs" data-bottom>${msgs}</div></div>
    </div></div>`;
}

// ---------- Steam ----------

export function pageSteam(v: View): string {
  const s = v.data.steam;
  if (!s) return empty(icons.gamepad, "Looking for Steam…");
  if (!s.found) return empty(icons.gamepad, "Steam not found", "Set the Steam folder in settings if it is installed.");
  const p = s.playing;
  const g = v.data.game;
  const stat = (label: string, value: string, cls = "") => `<div class="gs-stat"><div class="gs-v num ${cls}">${value}</div><div class="gs-k">${label}</div></div>`;
  const pingCls = (ms: number) => (ms >= 120 ? "bad-t" : ms >= 60 ? "warn-t" : "good-t");
  const gameStats = p
    ? `<div class="g-stats">${[
        stat("FPS", g && g.fps ? String(round(g.fps.avg)) : "–"),
        stat("1% low", g && g.fps ? String(round(g.fps.low1)) : "–"),
        // Games that talk over UDP relays (Dota, CS) show no server to time: fall back to internet ping.
        g && g.ping !== null
          ? stat("Server ping", `${round(g.ping)}<small> ms</small>`, pingCls(g.ping))
          : stat("Internet ping", v.data.network && v.data.network.latency !== null ? `${round(v.data.network.latency)}<small> ms</small>` : "–", v.data.network && v.data.network.latency !== null ? pingCls(v.data.network.latency) : ""),
        stat("Game CPU", g && g.cpu !== null ? `${round(g.cpu)}<small>%</small>` : "–"),
        stat("Game RAM", g ? `${g.ramGB.toFixed(1)}<small> GB</small>` : "–"),
      ].join("")}</div>`
    : "";
  const now_ = p
    ? `<div class="card st-now playing"><img class="st-cover big" src="/steam/${p.id}.jpg"><div class="st-info"><div class="cap">Playing now</div><div class="st-name">${esc(p.name)}</div><div class="muted num">${icons.clock} ${fmtCountdown(now() / 1000 - p.since)} this session${g && g.fpsStatus === "denied" ? " · FPS needs admin rights" : ""}</div></div></div>${gameStats}`
    : `<div class="card st-now"><div class="st-info"><div class="cap">Steam</div><div class="st-name muted">Not playing</div><div class="muted">Pick a recent game to launch it.</div></div></div>`;
  const recent = s.recent
    .map(
      (g) =>
        `<div class="card st-game" data-f="steam:${g.id}"><img class="st-cover" src="/steam/${g.id}.jpg" onerror="this.style.visibility='hidden'"><div class="st-g-text"><div class="st-g-name">${esc(g.name)}</div><div class="muted num">${fmtAgo(g.lastPlayed)} · ${round(g.minutes / 60)} h${g.minutes2wk ? ` · ${(g.minutes2wk / 60).toFixed(1)} h in 2 wks` : ""}</div></div><div class="st-play">${icons.play}</div></div>`
    )
    .join("");
  return `<div class="steam">${now_}<div class="st-list">${recent || `<div class="muted">No recent games</div>`}</div></div>`;
}

// ---------- GitHub ----------

export function pageGithub(v: View): string {
  const g = v.data.github;
  if (!g) return empty(icons.github, "Loading GitHub…");
  if (!g.configured) return empty(icons.github, "GitHub not set up", "Add your username and a token in settings.");
  if (g.error && !g.weeks.length) return empty(icons.alert, "GitHub unavailable", g.error);
  const max = Math.max(1, ...g.weeks.map((w) => Math.max(...w)));
  const level = (n: number) => (n === 0 ? 0 : n <= max * 0.25 ? 1 : n <= max * 0.5 ? 2 : n <= max * 0.75 ? 3 : 4);
  const weeks = g.weeks.slice(-48);
  const cols = weeks
    .map((w) => `<div class="gh-col">${w.map((d) => `<i class="l${level(d)}"></i>`).join("")}</div>`)
    .join("");
  const split = g.split;
  const totalSplit = split.commits + split.prs + split.reviews + split.issues || 1;
  const splitRow = (label: string, n: number, cls: string) =>
    `<div class="gs"><span class="gs-l">${label}</span>${bar((n / totalSplit) * 100, cls, true)}<span class="num muted">${n}</span></div>`;
  const delta = g.thisWeek - g.lastWeek;
  return `<div class="github">
    <div class="card gh-cal">${caption(`${g.total} contributions in the last year`, ` <span class="cap-sub">@${esc(g.user)}</span>`)}<div class="gh-grid">${cols}</div></div>
    <div class="gh-stats">
      <div class="card mini"><div class="mini-l">${icons.fire}Streak</div><div class="mini-v num">${g.streak}<small> d</small></div><div class="mini-s muted">longest ${g.longest} d</div></div>
      <div class="card mini"><div class="mini-l">${icons.calendar}This week</div><div class="mini-v num">${g.thisWeek}</div><div class="mini-s num ${delta >= 0 ? "good-t" : "bad-t"}">${delta >= 0 ? "+" : ""}${delta} vs last</div></div>
      <div class="card mini"><div class="mini-l">${icons.bolt}Best day</div><div class="mini-v num">${g.bestDay}</div></div>
      <div class="card gh-split">${splitRow("Commits", split.commits, "cpu")}${splitRow("PRs", split.prs, "gpu")}${splitRow("Reviews", split.reviews, "ram")}${splitRow("Issues", split.issues, "accent")}</div>
    </div>
    <div class="card gh-repos">${caption("Top repos")}${g.topRepos.map((r) => `<span class="repo">${esc(r.name)} <b class="num">${r.commits}</b></span>`).join("") || `<span class="muted">No commits this year</span>`}</div>
  </div>`;
}
