// The USB link to the Car Thing, through adb: find the device, keep `adb reverse` in place so the
// Car Thing can reach the companion at 127.0.0.1:<port>, set its clock and screen brightness, and
// install the loader page.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";

const WEBAPP = "/usr/share/qt-superbird-app/webapp";
const BACKUP = "/var/sidecar-backup/webapp";
const BACKLIGHT = "/sys/class/backlight/aml-bl/brightness";

let cachedAdb: string | null | undefined;

// adb: Sidecar's own copy, platform-tools on PATH, or the one DeskThing ships.
export function adbPath(): string | null {
  if (cachedAdb !== undefined) return cachedAdb;
  const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  const candidates = [
    path.join(here, "..", "bin", "adb.exe"),
    path.join(os.homedir(), "AppData", "Local", "Android", "Sdk", "platform-tools", "adb.exe"),
    path.join(os.homedir(), "AppData", "Local", "Programs", "deskthing", "resources", "win", "adb.exe"),
  ];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, "adb.exe"));
  }
  cachedAdb = candidates.find((p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  }) || null;
  return cachedAdb;
}

// One adb command at a time: the Car Thing's old adbd crashes when two sessions overlap, and when it
// dies the device's whole USB connection goes with it until the next reboot.
let adbQueue: Promise<unknown> = Promise.resolve();
let lastDeviceCmd = 0;

// Which device commands go to: the Car Thing's transport id from the last `adb devices -l`. Without it,
// adb picks "the" device, which is wrong (or an error) once a phone or tablet is plugged in too.
let target: string[] = [];

export function adb(args: string[], timeoutMs = 15_000): Promise<string> {
  const bin = adbPath();
  if (!bin) return Promise.reject(new Error("adb not found"));
  const run = () =>
    new Promise<string>((resolve, reject) => {
      const full = args[0] === "devices" ? args : [...target, ...args];
      execFile(bin, full, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
        if (err) reject(new Error((String(stderr).trim() || err.message).split(/\r?\n/)[0]));
        else resolve(String(stdout));
      });
    });
  // Space out commands that open a session on the device itself; "devices" only asks the PC's adb server.
  const touchesDevice = args[0] !== "devices";
  const spaced = () =>
    touchesDevice
      ? new Promise<void>((r) => setTimeout(r, Math.max(0, lastDeviceCmd + 1500 - Date.now()))).then(() => {
          lastDeviceCmd = Date.now();
          return run();
        })
      : run();
  const p = adbQueue.then(spaced, spaced);
  adbQueue = p.catch(() => {});
  return p;
}

export const shell = (cmd: string, timeoutMs?: number) => adb(["shell", cmd], timeoutMs);

// Serial of the connected Car Thing, or null. Also points every later command at it.
export async function findDevice(): Promise<string | null> {
  const d = parseDevices(await adb(["devices", "-l"], 8000));
  target = !d ? [] : d.transportId ? ["-t", d.transportId] : d.serial !== "(no serial number)" ? ["-s", d.serial] : [];
  return d ? d.serial : null;
}

// The serial can be "(no serial number)" (seen after a PC start: the Car Thing came up without its
// USB serial string), so match anything up to the state, and address it by transport id. Only the
// Car Thing counts: any other phone or tablet on adb is left alone.
export function parseDevices(out: string): { serial: string; transportId: string | null } | null {
  const lines = out.split(/\r?\n/).slice(1).map((l) => /^(.+?)\s+device\b(.*)$/.exec(l.trim())).filter(Boolean) as RegExpExecArray[];
  const thing = lines.find((m) => /Car_Thing|superbird|spotify/i.test(m[2]));
  if (!thing) return null;
  const t = /\btransport_id:(\d+)/.exec(thing[2]);
  return { serial: thing[1], transportId: t ? t[1] : null };
}

export async function ensureReverse(port: number) {
  const list = await adb(["reverse", "--list"]);
  if (!list.includes(`tcp:${port} tcp:${port}`)) await adb(["reverse", `tcp:${port}`, `tcp:${port}`]);
}

export async function syncClock() {
  await shell(`date -u -s @${Math.floor(Date.now() / 1000)} >/dev/null`);
}

export async function setBrightness(level: number) {
  const v = Math.max(0, Math.min(255, Math.round(level)));
  await shell(`echo ${v} > ${BACKLIGHT}`);
}

// Everything needed on connect in one shell session: set brightness, report whether Sidecar is installed.
export async function connectSetup(level: number): Promise<{ loader: boolean; backup: boolean; watchdog: boolean }> {
  const v = Math.max(0, Math.min(255, Math.round(level)));
  const out = await shell(
    `echo ${v} > ${BACKLIGHT}; echo "loader=$(grep -c sidecar-loader ${WEBAPP}/index.html 2>/dev/null)"; ` +
      `if [ -f ${BACKUP}/index.html ]; then echo backup=1; else echo backup=0; fi; ` +
      `if [ -f ${WATCHDOG_SCRIPT} ] && [ -f ${WATCHDOG_CONF} ]; then echo watchdog=1; else echo watchdog=0; fi`
  );
  const val = (k: string) => parseInt((new RegExp(`${k}=(\\d+)`).exec(out) || [])[1] || "0", 10);
  return { loader: val("loader") > 0, backup: val("backup") > 0, watchdog: val("watchdog") > 0 };
}

// adbd watchdog (device/adbd-watchdog.sh): restarts the Car Thing's adbd and USB link if adbd dies,
// so a crash no longer needs a replug. Script on /var, started by supervisord.
const WATCHDOG_SCRIPT = "/var/sidecar/adbd-watchdog.sh";
const WATCHDOG_CONF = "/etc/supervisor.d/sidecar-adbd-watchdog.conf";

export async function installWatchdog(scriptFile: string) {
  const tmp = path.join(os.tmpdir(), "sidecar-adbd-watchdog.sh");
  fs.writeFileSync(tmp, fs.readFileSync(scriptFile, "utf8").replace(/\r\n/g, "\n"));
  await shell("mkdir -p /var/sidecar");
  await adb(["push", tmp, WATCHDOG_SCRIPT]);
  const conf = [
    "; sidecar: restarts adbd and the USB link if adbd dies",
    "[program:sidecar-adbd-watchdog]",
    `command=/bin/sh ${WATCHDOG_SCRIPT}`,
    "autostart=true",
    "autorestart=true",
    "stdout_logfile=/dev/null",
    "stderr_logfile=/dev/null",
  ].join("\\n");
  await shell(
    `chmod 755 ${WATCHDOG_SCRIPT} && mount -o remount,rw / && printf '${conf}\\n' > ${WATCHDOG_CONF}; sync; mount -o remount,ro /; ` +
      `supervisorctl reread >/dev/null 2>&1; supervisorctl update >/dev/null 2>&1; supervisorctl status sidecar-adbd-watchdog`,
    30_000
  );
}

export async function removeWatchdog() {
  await shell(
    `supervisorctl stop sidecar-adbd-watchdog >/dev/null 2>&1; mount -o remount,rw / && rm -f ${WATCHDOG_CONF}; sync; mount -o remount,ro /; ` +
      `rm -f ${WATCHDOG_SCRIPT}; supervisorctl reread >/dev/null 2>&1; supervisorctl update >/dev/null 2>&1; true`
  );
}

export async function loaderInstalled(): Promise<boolean> {
  const out = await shell(`grep -c sidecar-loader ${WEBAPP}/index.html 2>/dev/null || true`);
  return parseInt(out, 10) > 0;
}

// One-time: back up DeskThing's web app on the device (once) and put Sidecar's loader in its place.
export async function installLoader(loaderFile: string, port: number) {
  const html = fs.readFileSync(loaderFile, "utf8").replace(/__PORT__/g, String(port));
  const tmp = path.join(os.tmpdir(), "sidecar-loader.html");
  fs.writeFileSync(tmp, html);
  await shell(
    `mount -o remount,rw / && if [ ! -d ${BACKUP} ]; then mkdir -p /var/sidecar-backup && cp -a ${WEBAPP} ${BACKUP}; fi && rm -rf ${WEBAPP} && mkdir -p ${WEBAPP}`,
    60_000
  );
  try {
    await adb(["push", tmp, `${WEBAPP}/index.html`]);
  } finally {
    await shell(`sync; mount -o remount,ro / || true`);
  }
  await shell("supervisorctl restart chromium >/dev/null 2>&1 || true");
}

// Undo: put DeskThing's web app back.
export async function restoreDeskThing() {
  await shell(
    `test -d ${BACKUP} && mount -o remount,rw / && rm -rf ${WEBAPP} && cp -a ${BACKUP} ${WEBAPP} && sync; mount -o remount,ro / ; supervisorctl restart chromium >/dev/null 2>&1 || true`,
    60_000
  );
}

// Keeps the link alive: checks for the device every few seconds and re-applies reverse/clock on (re)connect.
export class DeviceLink {
  serial: string | null = null;
  private seenAt = 0;
  private reverseAt = 0;
  lastError = "";
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private port: number;
  private onConnect: (serial: string) => void;
  private linkLost: () => boolean;

  constructor(port: number, onConnect: (serial: string) => void, linkLost: () => boolean = () => false) {
    this.port = port;
    this.onConnect = onConnect;
    this.linkLost = linkLost;
  }

  start() {
    void this.check();
    this.timer = setInterval(() => void this.check(), 5000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  private async check() {
    if (this.busy) return;
    // Troubleshooting switch: while ~/.sidecar/nolink exists, leave the device alone.
    if (fs.existsSync(path.join(process.env.SIDECAR_HOME || path.join(os.homedir(), ".sidecar"), "nolink"))) {
      this.serial = null;
      return;
    }
    this.busy = true;
    try {
      const serial = await findDevice();
      if (!serial) {
        if (this.serial) console.log("[adb] Car Thing disconnected");
        this.serial = null;
        this.seenAt = 0;
        return;
      }
      // Commands sent while the Car Thing is still booting can crash its adbd, so leave it alone
      // briefly after it appears. Usually it has been up a while by then (after a PC restart Windows
      // only lists it once the adb server starts, ~45 s into its boot), and the watchdog on the
      // device brings USB back in ~12 s if a crash happens anyway, so a short wait is enough.
      if (!this.seenAt) {
        this.seenAt = Date.now();
        console.log("[adb] Car Thing found, letting it finish starting up");
      }
      if (Date.now() - this.seenAt < 15_000) return;
      const fresh = serial !== this.serial;
      // The port link is lost whenever the PC's adb server restarts. Never ask the device for its
      // list ("adb reverse --list" crashes this adbd); the server says when the screen has been
      // away too long, and then the link is simply set again (at most once a minute).
      if (fresh || (this.linkLost() && Date.now() - this.reverseAt > 60_000)) {
        if (!fresh) console.log("[adb] the Car Thing screen is not reaching Sidecar, setting the port link again");
        this.reverseAt = Date.now();
        await adb(["reverse", `tcp:${this.port}`, `tcp:${this.port}`]);
      }
      this.serial = serial;
      // The device clock is left alone: jumping it from 2015 to now made the Car Thing drop off USB
      // (likely its watchdog rebooting it). The screen takes its time from the PC instead.
      if (fresh) {
        console.log(`[adb] Car Thing connected (${serial})`);
        this.onConnect(serial);
      }
      this.lastError = "";
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== this.lastError) console.warn("[adb]", msg);
      this.lastError = msg;
    } finally {
      this.busy = false;
    }
  }
}
