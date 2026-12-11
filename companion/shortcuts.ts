// Shortcut tiles. The Car Thing only ever sends a tile number; the command comes from the settings
// on this PC, so nothing the client sends is ever run as a command.

import { execFile, spawn } from "node:child_process";
import type { ShortcutKind } from "../shared/types.ts";

export interface Shortcut {
  label: string;
  kind: ShortcutKind;
  arg: string; // the path/URL for open, the command for run
}

// Toggles mute on the default microphone (and the default communications mic, if it is a different
// device) through the Windows Core Audio API. Prints "muted" or "unmuted".
const MIC_TOGGLE_PS = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int RegisterControlChangeNotify(IntPtr p); int UnregisterControlChangeNotify(IntPtr p);
  int GetChannelCount(out uint c); int SetMasterVolumeLevel(float l, ref Guid g);
  int SetMasterVolumeLevelScalar(float l, ref Guid g); int GetMasterVolumeLevel(out float l);
  int GetMasterVolumeLevelScalar(out float l); int SetChannelVolumeLevel(uint c, float l, ref Guid g);
  int SetChannelVolumeLevelScalar(uint c, float l, ref Guid g); int GetChannelVolumeLevel(uint c, out float l);
  int GetChannelVolumeLevelScalar(uint c, out float l);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid g);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  int Activate(ref Guid iid, int clsCtx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
  int OpenPropertyStore(int access, out IntPtr store);
  int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  int EnumAudioEndpoints(int flow, int mask, out IntPtr devices);
  int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCom { }
public static class SidecarMic {
  static IMMDevice Device(int role) {
    var e = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
    IMMDevice d;
    Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(1, role, out d)); // 1 = capture
    return d;
  }
  static IAudioEndpointVolume Volume(IMMDevice d) {
    Guid iid = typeof(IAudioEndpointVolume).GUID;
    object o;
    Marshal.ThrowExceptionForHR(d.Activate(ref iid, 23, IntPtr.Zero, out o));
    return (IAudioEndpointVolume)o;
  }
  public static bool Toggle() {
    IMMDevice main = Device(0); // console default
    IAudioEndpointVolume v = Volume(main);
    bool muted;
    Marshal.ThrowExceptionForHR(v.GetMute(out muted));
    bool next = !muted;
    Guid ctx = Guid.Empty;
    Marshal.ThrowExceptionForHR(v.SetMute(next, ref ctx));
    try {
      IMMDevice comms = Device(2); // communications default (Discord, Teams)
      string a, b;
      main.GetId(out a); comms.GetId(out b);
      if (a != b) Volume(comms).SetMute(next, ref ctx);
    } catch { }
    return next;
  }
}
'@
if ([SidecarMic]::Toggle()) { 'muted' } else { 'unmuted' }
`;

export function encodePowerShell(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

const MEDIA_KEYS: Record<string, number> = {
  mute: 173,
  voldown: 174,
  volup: 175,
  next: 176,
  prev: 177,
  playpause: 179,
};

// "Label | action". A bare action with no label uses the action as the label.
export function parseShortcut(raw: string): Shortcut | null {
  const s = (raw || "").trim();
  if (!s) return null;
  const bar = s.indexOf("|");
  const label = (bar >= 0 ? s.slice(0, bar) : s).trim();
  const action = (bar >= 0 ? s.slice(bar + 1) : s).trim();
  if (!action) return null;
  const word = action.split(/\s+/)[0].toLowerCase();
  if (word === "lock") return { label: label || "Lock", kind: "lock", arg: "" };
  if (word === "micmute" && action.toLowerCase() === word) return { label: label || "Mic", kind: "micmute", arg: "" };
  if ((word === "brightup" || word === "brightdown") && action.toLowerCase() === word) {
    return { label: label || (word === "brightup" ? "Brighter" : "Dimmer"), kind: word, arg: "" };
  }
  if (word in MEDIA_KEYS && action.toLowerCase() === word) {
    return { label: label || word, kind: word as Shortcut["kind"], arg: "" };
  }
  if (word === "open") {
    const target = action.slice(4).trim().replace(/^"(.*)"$/, "$1");
    if (!target) return null;
    return { label: label || target, kind: "open", arg: target };
  }
  return { label: label || action, kind: "run", arg: action };
}

export function expandEnv(s: string, env: NodeJS.ProcessEnv = process.env): string {
  return s.replace(/%([^%\s]+)%/g, (m, name: string) => {
    const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
    return key !== undefined && env[key] !== undefined ? env[key]! : m;
  });
}

// How each kind is started: [program, args, verbatim args (cmd quoting)].
export function commandFor(sc: Shortcut): [string, string[], boolean] {
  switch (sc.kind) {
    case "lock":
      return ["rundll32.exe", ["user32.dll,LockWorkStation"], false];
    case "micmute":
      return ["powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodePowerShell(MIC_TOGGLE_PS)], false];
    case "open": {
      // Explorer opens it in your own (non-admin) session even when Sidecar runs as admin.
      return ["explorer.exe", [expandEnv(sc.arg).replace(/"/g, "")], false];
    }
    case "run":
      return ["cmd.exe", ["/d", "/s", "/c", `"${sc.arg}"`], true];
    default: {
      const code = MEDIA_KEYS[sc.kind];
      return [
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", `(New-Object -ComObject WScript.Shell).SendKeys([char]${code})`],
        false,
      ];
    }
  }
}

// Start the shortcut. Resolves once it is clearly running or finished: a quick non-zero exit is an error,
// and something still running after 1.5 s (an app it opened) counts as success.
export function runShortcut(sc: Shortcut): Promise<{ ok: boolean; error?: string; message?: string }> {
  const [cmd, args, verbatim] = commandFor(sc);
  if (sc.kind === "micmute") return runForOutput(cmd, args);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: { ok: boolean; error?: string }) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, windowsVerbatimArguments: verbatim, stdio: "ignore" });
    } catch (err) {
      finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    child.once("error", (err) => finish({ ok: false, error: err.message }));
    // explorer.exe exits with 1 even when it worked.
    child.once("exit", (code) => finish(code === 0 || cmd === "explorer.exe" ? { ok: true } : { ok: false, error: `exit code ${code}` }));
    setTimeout(() => {
      finish({ ok: true });
      child.unref();
    }, 1500);
  });
}

// Mic toggle: wait for PowerShell to say which way it went (first run compiles the helper, ~1-2 s).
function runForOutput(cmd: string, args: string[]): Promise<{ ok: boolean; error?: string; message?: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 10_000 }, (err, stdout, stderr) => {
      const out = String(stdout).trim().split(/\r?\n/).pop() || "";
      if (out === "muted") return resolve({ ok: true, message: "Mic muted" });
      if (out === "unmuted") return resolve({ ok: true, message: "Mic on" });
      const why = String(stderr).trim().split(/\r?\n/)[0] || (err ? err.message : "no answer");
      resolve({ ok: false, error: /0x80070490|Element not found/i.test(why) ? "No microphone found" : why.slice(0, 80) });
    });
  });
}
