// Sidecar on the Car Thing. Loaded from the PC companion (http://127.0.0.1:8891) by device/loader.html.
// Data arrives over Server-Sent Events; actions are POSTed to /api/action.
//
// Knob navigation has two levels:
//   rail: turning moves between pages (shown live), pressing enters the page;
//   page: turning moves a highlight across the page's controls, pressing activates it;
//         the back button (or 20 s idle) returns to the rail.
// Top buttons 1-4 jump to preset pages; button 5 (the Car Thing's mute button) toggles the PC mic.
// Written for the Car Thing's Chrome 69 (the build lowers newer syntax; no flex gap in CSS).

import "./index.css";
import type { Action, ActionResult, PageId, Payloads } from "../shared/types";
import { icons } from "./icons";
import { clock, clockParts, esc, now } from "./format";
import {
  PAGE_META,
  pageCalendar,
  pageClaude,
  pageGithub,
  pageDiscord,
  pageHome,
  pageMedia,
  pageNetwork,
  pagePC,
  pageShortcuts,
  pageSteam,
  pageWeather,
  type View,
} from "./pages";

const view: View = { data: {}, pages: [], cpuHist: [], gpuHist: [] };
let pages: PageId[] = ["home", "pc", "claude", "calendar", "weather", "media", "network", "shortcuts", "steam"];
let presets: PageId[] = ["home", "media", "claude", "shortcuts"];
let page: PageId = "home";
let mode: "rail" | "page" = "rail";
let focus = 0;
let running = -1;
let connected = false;
let lastData = 0;
let firstBuild = 0;
let mediaBase: { pos: number; at: number; playing: boolean } | null = null;

// ---------- DOM ----------

const app = document.getElementById("app") as HTMLElement;
app.innerHTML = `
  <nav id="rail"></nav>
  <main id="content"><div id="page"></div><div id="banner"></div></main>
  <div id="toast"></div>
  <div id="bright"><div class="br-box">
    <div class="br-btn" data-br="-10">${icons.brightdown}</div>
    <div class="br-mid"><div class="br-pct num"></div><div class="bar"><div class="fill accent"></div></div><div class="br-note"></div></div>
    <div class="br-btn" data-br="10">${icons.brightup}</div>
  </div></div>
  <div id="vol"><div class="br-box vol-box">
    <div class="br-btn" data-vol="-10">${icons.voldown}</div>
    <div class="br-mid"><div class="vol-who"></div><div class="br-pct num"></div><div class="bar"><div class="fill accent"></div></div><div class="br-note">Turn the knob · press to close</div></div>
    <div class="br-btn" data-vol="10">${icons.volup}</div>
    <div class="vol-mute" data-vol="mute"></div>
  </div></div>
  <div id="offline"><div class="off-clock num"></div><div class="off-note">Waiting for the PC…</div></div>`;
const railEl = document.getElementById("rail") as HTMLElement;
const pageEl = document.getElementById("page") as HTMLElement;
const bannerEl = document.getElementById("banner") as HTMLElement;
const toastEl = document.getElementById("toast") as HTMLElement;
const offlineEl = document.getElementById("offline") as HTMLElement;
const brightEl = document.getElementById("bright") as HTMLElement;
const volEl = document.getElementById("vol") as HTMLElement;

// ---------- Discord volume overlay (press a person on the Discord page) ----------

let volUser = "";
let volPct = 100;
let volTimer: number | undefined;
let volSend: number | undefined;

function volMember() {
  const d = view.data.discord;
  return d ? d.members.filter((m) => m.id === volUser)[0] : undefined;
}

function drawVol() {
  const m = volMember();
  if (!m) return closeVol();
  (volEl.querySelector(".vol-who") as HTMLElement).textContent = m.name;
  (volEl.querySelector(".br-pct") as HTMLElement).textContent = `${volPct}%`;
  (volEl.querySelector(".fill") as HTMLElement).style.width = `${volPct / 2}%`;
  const mute = volEl.querySelector(".vol-mute") as HTMLElement;
  mute.innerHTML = `${m.localMute ? icons.micmute : icons.mute}<span>${m.localMute ? "Unmute" : "Mute for me"}</span>`;
  mute.className = `vol-mute${m.localMute ? " on" : ""}`;
}

function openVol(user: string) {
  volUser = user;
  const m = volMember();
  if (!m) return;
  volPct = m.volume;
  volEl.className = "show";
  drawVol();
  bumpVol();
}

function closeVol() {
  volUser = "";
  volEl.className = "";
  if (volTimer) clearTimeout(volTimer);
}

function bumpVol() {
  if (volTimer) clearTimeout(volTimer);
  volTimer = window.setTimeout(closeVol, 5000);
}

function stepVol(dir: number) {
  volPct = Math.max(0, Math.min(200, dir > 0 ? Math.floor(volPct / 10) * 10 + 10 : Math.ceil(volPct / 10) * 10 - 10));
  drawVol();
  bumpVol();
  if (volSend) clearTimeout(volSend);
  const user = volUser;
  const level = volPct;
  volSend = window.setTimeout(() => {
    volSend = undefined;
    post({ action: "discord", op: "volume", user, level }).then((r) => {
      if (!r.ok) toast(false, r.error || "Volume failed");
    });
  }, 150);
}

// ---------- brightness overlay (hold the knob, or tap the clock) ----------

let brightOpen = false;
let brightPct = 70;
let brightNight = false;
let brightTimer: number | undefined;
let brightSend: number | undefined;

function drawBright() {
  (brightEl.querySelector(".br-pct") as HTMLElement).textContent = `${brightPct}%`;
  (brightEl.querySelector(".fill") as HTMLElement).style.width = `${brightPct}%`;
  (brightEl.querySelector(".br-note") as HTMLElement).textContent = brightNight ? "Night brightness · turn the knob" : "Brightness · turn the knob";
}

function openBright() {
  brightOpen = true;
  drawBright();
  brightEl.className = "show";
  bumpBright();
}

function closeBright() {
  brightOpen = false;
  brightEl.className = "";
  if (brightTimer) clearTimeout(brightTimer);
}

function bumpBright() {
  if (brightTimer) clearTimeout(brightTimer);
  brightTimer = window.setTimeout(closeBright, 4000);
}

// Show the change at once; send the final level shortly after the knob stops.
function stepBright(dir: number) {
  const min = brightNight ? 0 : 5;
  brightPct = Math.max(min, Math.min(100, (dir > 0 ? Math.floor(brightPct / 10) * 10 + 10 : Math.ceil(brightPct / 10) * 10 - 10)));
  if (brightPct < min) brightPct = min;
  drawBright();
  bumpBright();
  if (brightSend) clearTimeout(brightSend);
  const level = brightPct;
  brightSend = window.setTimeout(() => {
    post({ action: "brightness", level }).then((r) => {
      if (!r.ok) toast(false, r.error || "Brightness failed");
    });
  }, 150);
}

function renderRail() {
  const alerts = view.data.alerts || [];
  railEl.className = mode === "page" ? "in-page" : "";
  railEl.innerHTML = pages
    .map((p) => {
      const badge = p === "claude" && alerts.length ? `<i class="badge ${alerts[0].kind}"></i>` : "";
      return `<div class="tab${p === page ? " on" : ""}" data-tab="${p}">${PAGE_META[p].icon}${badge}</div>`;
    })
    .join("");
}

function mediaPos(): number | null {
  if (!mediaBase) return null;
  const m = view.data.media;
  if (!m) return null;
  const p = mediaBase.playing ? mediaBase.pos + (Date.now() - mediaBase.at) / 1000 : mediaBase.pos;
  return m.dur > 0 ? Math.min(m.dur, p) : p;
}

function renderPage() {
  const scroller = pageEl.querySelector("[data-scroll]") as HTMLElement | null;
  const keep = scroller ? scroller.scrollTop : 0;
  let html = "";
  switch (page) {
    case "home": html = pageHome(view); break;
    case "pc": html = pagePC(view); break;
    case "claude": html = pageClaude(view); break;
    case "calendar": html = pageCalendar(view); break;
    case "weather": html = pageWeather(view); break;
    case "media": html = pageMedia(view, mediaPos()); break;
    case "network": html = pageNetwork(view); break;
    case "shortcuts": html = pageShortcuts(view, running); break;
    case "steam": html = pageSteam(view); break;
    case "github": html = pageGithub(view); break;
    case "discord": html = pageDiscord(view); break;
  }
  pageEl.className = `p-${page}`;
  pageEl.innerHTML = html;
  const again = pageEl.querySelector("[data-scroll]") as HTMLElement | null;
  if (again && keep) again.scrollTop = keep;
  const bottom = pageEl.querySelector("[data-bottom]") as HTMLElement | null;
  if (bottom) bottom.scrollTop = bottom.scrollHeight;
  applyFocus(false);
}

function renderBanner() {
  const alerts = view.data.alerts || [];
  if (!alerts.length || page === "claude" || page === "home") {
    bannerEl.className = "";
    bannerEl.innerHTML = "";
    return;
  }
  const a = alerts[0];
  bannerEl.className = `show ${a.kind}`;
  bannerEl.innerHTML = `${a.kind === "permission" ? icons.lock : icons.spark}<span><b>${a.kind === "permission" ? "Claude needs permission" : "Claude is waiting"}</b> · ${esc(a.project || "Claude Code")}</span>`;
}

const USES: Record<keyof Payloads, PageId[]> = {
  config: [],
  stats: ["home", "pc"],
  weather: ["home", "weather"],
  calendar: ["home", "calendar"],
  claude: ["home", "claude"],
  alerts: ["home", "claude"],
  media: ["home", "media"],
  audio: ["media", "shortcuts"],
  network: ["home", "pc", "network", "steam"],
  shortcuts: ["shortcuts"],
  steam: ["steam"],
  game: ["steam"],
  github: ["github"],
  discord: ["discord"],
};

// ---------- focus (knob inside a page) ----------

function focusables(): HTMLElement[] {
  return Array.prototype.slice.call(pageEl.querySelectorAll("[data-f]"));
}

function applyFocus(scroll: boolean) {
  const els = focusables();
  for (let i = 0; i < els.length; i++) els[i].classList.remove("focus");
  if (mode !== "page") return;
  if (!els.length) {
    setMode("rail");
    return;
  }
  // On the Media page the knob turns the volume, so it stays on Play (or Start playing): pressing the
  // knob plays or pauses.
  if (page === "media") {
    for (let i = 0; i < els.length; i++) {
      const f = els[i].getAttribute("data-f");
      if (f === "media:playpause" || (f === "media:startmusic" && els[i].classList.contains("m-start"))) focus = i;
    }
  }
  if (focus >= els.length) focus = els.length - 1;
  const el = els[focus];
  el.classList.add("focus");
  if (scroll) {
    const box = el.closest("[data-scroll]") as HTMLElement | null;
    if (box) {
      const top = el.offsetTop - box.offsetTop;
      if (top < box.scrollTop + 8) box.scrollTop = Math.max(0, top - 8);
      else if (top + el.offsetHeight > box.scrollTop + box.clientHeight - 8) box.scrollTop = top + el.offsetHeight - box.clientHeight + 8;
    }
  }
}

let idleTimer: number | undefined;
function touchIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  if (mode === "page") idleTimer = window.setTimeout(() => setMode("rail"), 20000);
}

function setMode(m: "rail" | "page") {
  mode = m;
  if (m === "page") focus = 0;
  renderRail();
  applyFocus(true);
  touchIdle();
}

function goPage(p: PageId) {
  if (pages.indexOf(p) < 0) return;
  page = p;
  mode = "rail";
  focus = 0;
  renderRail();
  renderPage();
  renderBanner();
}

function stepPage(dir: number) {
  const i = pages.indexOf(page);
  goPage(pages[(i + dir + pages.length) % pages.length]);
}

// ---------- actions ----------

let toastTimer: number | undefined;
function toast(ok: boolean, text: string) {
  toastEl.innerHTML = `<span class="t-icon">${ok ? icons.check : icons.alert}</span><span>${esc(text)}</span>`;
  toastEl.className = `show ${ok ? "ok" : "err"}`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.className = ""), 2200);
}

function post(a: Action): Promise<ActionResult> {
  return fetch("/api/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(a) })
    .then((r) => r.json() as Promise<ActionResult>)
    .catch(() => ({ ok: false, error: "PC not reachable" }));
}

function act(f: string) {
  const [kind, arg] = f.split(":");
  if (kind === "open") return goPage(arg as PageId);
  if (kind === "row") return;
  if (kind === "dvol") return openVol(arg);
  let a: Action | null = null;
  let label = "";
  if (kind === "media") {
    a = { action: "media", cmd: arg as "playpause" };
    if (arg === "startmusic") toast(true, "Opening Apple Music…");
  }
  else if (kind === "tile") {
    const i = Number(arg);
    a = { action: "shortcut", index: i };
    const t = (view.data.shortcuts || [])[i];
    label = t ? t.label : "";
    running = i;
    renderPage();
  } else if (kind === "steam") a = { action: "steam", id: Number(arg) };
  else if (kind === "speedtest") a = { action: "speedtest" };
  else if (kind === "dc") a = { action: "discord", op: arg as "mute" };
  if (!a) return;
  post(a).then((r) => {
    if (kind === "tile") {
      running = -1;
      renderPage();
    }
    if (r.message || !r.ok || kind === "tile") toast(r.ok, r.ok ? r.message || label || "Done" : `${label ? label + ": " : ""}${r.error || "failed"}`);
  });
}

// ---------- input ----------

let lastWheel = 0;
window.addEventListener(
  "wheel",
  (e: WheelEvent) => {
    e.preventDefault();
    const t = Date.now();
    if (t - lastWheel < 140) return;
    const dir = e.deltaY > 0 ? 1 : e.deltaY < 0 ? -1 : e.deltaX > 0 ? 1 : e.deltaX < 0 ? -1 : 0;
    if (!dir) return;
    lastWheel = t;
    if (volUser) stepVol(dir);
    else if (brightOpen) stepBright(dir);
    else if (mode === "rail") stepPage(dir);
    // On the Media page the knob is the PC's volume (the on-screen buttons are the music app's).
    else if (page === "media") {
      act(dir > 0 ? "media:volup" : "media:voldown");
      touchIdle();
    }
    else {
      const n = focusables().length;
      if (!n) return setMode("rail");
      focus = Math.max(0, Math.min(n - 1, focus + dir));
      applyFocus(true);
      touchIdle();
    }
  },
  { passive: false } as AddEventListenerOptions
);

function isKey(e: KeyboardEvent, ...names: string[]) {
  return names.indexOf(e.code) >= 0 || names.indexOf(e.key) >= 0;
}

window.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.repeat) return;
  if (isKey(e, "Enter")) {
    // A short press acts on key up; holding for 0.6 s opens brightness instead.
    e.preventDefault();
    if (volUser) {
      closeVol();
      enterDown = 0;
      return;
    }
    if (brightOpen) {
      closeBright();
      enterDown = 0;
      return;
    }
    enterDown = Date.now();
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = window.setTimeout(() => {
      enterDown = 0;
      openBright();
    }, 600);
    return;
  }
  if (isKey(e, "Escape", "Backspace", "BrowserBack")) {
    e.preventDefault();
    if (volUser) return closeVol();
    if (brightOpen) return closeBright();
    if (mode === "page") setMode("rail");
    else if (page !== "home") goPage("home");
    return;
  }
  // Top buttons: 1-4 are presets, the fifth (the original mute button) toggles the PC mic.
  for (let i = 1; i <= 4; i++) {
    if (isKey(e, `Digit${i}`, String(i))) {
      e.preventDefault();
      goPage(presets[i - 1]);
      return;
    }
  }
  if (isKey(e, "KeyM", "m", "M", "Digit5", "5", "AudioVolumeMute", "MicrophoneToggle")) {
    e.preventDefault();
    act("media:micmute");
  }
});

let enterDown = 0;
let holdTimer: number | undefined;
window.addEventListener("keyup", (e: KeyboardEvent) => {
  if (!isKey(e, "Enter")) return;
  if (holdTimer) clearTimeout(holdTimer);
  if (!enterDown) return; // was a hold, or closed the overlay
  enterDown = 0;
  if (mode === "rail") setMode("page");
  else {
    const el = focusables()[focus];
    if (el) act(el.getAttribute("data-f") || "");
    touchIdle();
  }
});

let touchStart: { x: number; y: number; t: number } | null = null;
let swiped = 0;
document.addEventListener("touchstart", (e: TouchEvent) => {
  const p = e.touches[0];
  touchStart = { x: p.clientX, y: p.clientY, t: Date.now() };
}, { passive: true } as AddEventListenerOptions);
document.addEventListener("touchend", (e: TouchEvent) => {
  if (!touchStart) return;
  const p = e.changedTouches[0];
  const dx = p.clientX - touchStart.x;
  const dy = p.clientY - touchStart.y;
  const fast = Date.now() - touchStart.t < 700;
  touchStart = null;
  // Vertical swipes scroll lists; horizontal swipes change page.
  if (fast && Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.6) {
    swiped = Date.now();
    stepPage(dx < 0 ? 1 : -1);
  }
}, { passive: true } as AddEventListenerOptions);

document.addEventListener("click", (e) => {
  if (Date.now() - swiped < 400) return;
  let el = e.target as HTMLElement | null;
  while (el && el !== document.body) {
    const vo = el.getAttribute("data-vol");
    if (vo === "mute") {
      bumpVol();
      post({ action: "discord", op: "localmute", user: volUser }).then((r) => toast(r.ok, r.ok ? r.message || "Done" : r.error || "failed"));
      return;
    }
    if (vo) return stepVol(Number(vo));
    if (el.id === "vol") return closeVol();
    const br = el.getAttribute("data-br");
    if (br) return stepBright(Number(br));
    if (el.id === "bright") return closeBright(); // tap outside the box
    if (el.hasAttribute("data-bright")) return openBright();
    const tab = el.getAttribute("data-tab");
    if (tab) return goPage(tab as PageId);
    const f = el.getAttribute("data-f");
    if (f) {
      if (mode === "page") setMode("rail");
      return act(f);
    }
    el = el.parentElement;
  }
});

// ---------- data ----------

function onData<K extends keyof Payloads>(type: K, payload: Payloads[K]) {
  lastData = Date.now();
  view.data[type] = payload;
  if (type === "discord" && volUser && !volSend) {
    const m = volMember();
    if (m) volPct = m.volume;
    drawVol();
  }
  if (type === "config") {
    const c = payload as Payloads["config"];
    if (c.build) {
      if (firstBuild && c.build !== firstBuild) return location.reload();
      firstBuild = c.build;
    }
    clock.skew = c.serverNow - Date.now();
    clock.tz = c.tz && c.tz.length ? c.tz : clock.tz;
    clock.h24 = c.clock24;
    try {
      localStorage.setItem("sidecar.tzOffset", String(clock.tz[clock.tz.length - 1][1]));
      localStorage.setItem("sidecar.clock24", c.clock24 ? "1" : "0");
    } catch (e) {
      // storage full or blocked: the offline clock just falls back to UTC
    }
    const changed = c.pages.join() !== pages.join();
    pages = c.pages.length ? c.pages : pages;
    view.pages = pages;
    presets = c.presets;
    if (!brightSend || !brightOpen) {
      brightPct = c.brightness;
      brightNight = c.night;
      if (brightOpen) drawBright();
    }
    if (pages.indexOf(page) < 0) page = "home";
    if (changed) renderRail();
    renderPage();
    return;
  }
  if (type === "stats") {
    const s = payload as Payloads["stats"];
    view.cpuHist.push(s.cpu);
    view.gpuHist.push(s.gpu ? s.gpu.util : null);
    if (view.cpuHist.length > 60) view.cpuHist.shift();
    if (view.gpuHist.length > 60) view.gpuHist.shift();
  }
  if (type === "media") {
    const m = payload as Payloads["media"];
    mediaBase = m ? { pos: m.pos, at: Date.now(), playing: m.playing } : null;
  }
  if (type === "alerts") {
    renderRail();
    renderBanner();
  }
  if (USES[type].indexOf(page) >= 0) {
    // Media ticks every second: only redraw when something visible changed.
    if (type === "media" && page !== "media") {
      const prev = pageEl.getAttribute("data-media");
      const m = payload as Payloads["media"];
      const key = m ? `${m.title}|${m.playing}|${m.artVersion}` : "";
      if (prev === key) return;
      pageEl.setAttribute("data-media", key);
    }
    if (type === "audio" && page === "shortcuts") {
      const a = payload as Payloads["audio"];
      const key = `${a.micMuted}|${a.spkMuted}`;
      if (pageEl.getAttribute("data-audio") === key) return;
      pageEl.setAttribute("data-audio", key);
    }
    renderPage();
  }
}

// Every data type the server sends (taken from USES, which the compiler keeps complete).
const TYPES = Object.keys(USES) as (keyof Payloads)[];

function connect() {
  const es = new EventSource("/events");
  es.onopen = () => {
    connected = true;
    offlineEl.className = "";
  };
  es.onerror = () => {
    connected = false;
  };
  TYPES.forEach((t) => {
    es.addEventListener(t, (ev: Event) => {
      try {
        onData(t, JSON.parse((ev as MessageEvent).data));
      } catch (e) {
        // ignore a malformed message
      }
    });
  });
}

// Offline: after 10 s without the PC, dim to a clock until it comes back (EventSource retries by itself).
function checkOffline() {
  const off = !connected && Date.now() - lastData > 10000;
  if (off) {
    const c = clockParts(now());
    (offlineEl.querySelector(".off-clock") as HTMLElement).textContent = c.hm;
  }
  offlineEl.className = off ? "show" : "";
}

// Clock, countdowns and the media seek bar tick without new data.
let lastMinute = -1;
setInterval(() => {
  checkOffline();
  const m = new Date(now()).getMinutes();
  if (m !== lastMinute) {
    lastMinute = m;
    if (page === "home" || page === "claude" || page === "calendar" || page === "steam") renderPage();
  }
  if (page === "media" && view.data.media && view.data.media.playing) renderPage();
}, 1000);

renderRail();
renderPage();
connect();

// For checking layouts with sample data (tools/cdp.ts eval, the PC browser): window.__sidecarData(type, payload)
(window as unknown as { __sidecarData: typeof onData }).__sidecarData = onData;
