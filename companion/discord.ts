// Discord: talks to the Discord app on this PC over its local RPC pipe (\\.\pipe\discord-ipc-N),
// signed in as the user's own Discord application. Shows the voice channel the user is in, who is
// talking, per-person volume (same as right-click > User Volume in Discord), and the channel's chat.
// Tokens stay on this PC (~/.sidecar/discord.json) and are never logged or sent to the Car Thing.

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { dataDir } from "./config.ts";
import type { DiscordData, DiscordMember, DiscordMessage } from "../shared/types.ts";

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;
const SCOPES = ["rpc", "rpc.voice.read", "rpc.voice.write", "messages.read"];
export const REDIRECT_URI = "http://localhost";

interface Tokens {
  clientId: string;
  access: string;
  refresh: string;
  expires: number; // epoch ms
  scopes: string[];
}

interface Member extends DiscordMember {
  avatarHash: string;
}

const tokenFile = () => path.join(dataDir(), "discord.json");

function loadTokens(clientId: string): Tokens | null {
  try {
    const t = JSON.parse(fs.readFileSync(tokenFile(), "utf8")) as Tokens;
    return t && t.clientId === clientId && t.access ? t : null;
  } catch {
    return null;
  }
}

function saveTokens(t: Tokens | null) {
  try {
    if (!t) fs.rmSync(tokenFile(), { force: true });
    else fs.writeFileSync(tokenFile(), JSON.stringify(t), { mode: 0o600 });
  } catch (err) {
    console.warn("[discord] could not save sign-in:", err instanceof Error ? err.message : err);
  }
}

export function validClientId(s: string): boolean {
  return /^\d{15,22}$/.test(s);
}

export class DiscordLink extends EventEmitter {
  private clientId = "";
  private secret = "";
  private sock: net.Socket | null = null;
  private buf = Buffer.alloc(0);
  private pending = new Map<string, { resolve: (d: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private onReady: ((ok: boolean, err?: string) => void) | null = null;
  private connecting = false;
  private authed = false;
  private timer: NodeJS.Timeout | null = null;
  private status: DiscordData["status"] = "setup";
  private message = "";
  private me = { id: "", mute: false, deaf: false };
  private channel: { id: string; name: string; guildId: string; guild: string } | null = null;
  private members = new Map<string, Member>();
  private speaking = new Set<string>();
  private messages: DiscordMessage[] = [];
  private chat = true;
  private subs: Array<{ evt: string; args: object }> = [];
  private changeTimer: NodeJS.Timeout | null = null;

  configure(clientId: string, secret: string) {
    if (clientId === this.clientId && secret === this.secret) return;
    const idChanged = clientId !== this.clientId;
    this.clientId = clientId;
    this.secret = secret;
    if (idChanged) this.disconnect();
    this.status = "setup"; // re-evaluated by ensure()
    this.message = "";
    this.changed();
    void this.ensure();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.ensure(), 10_000);
    void this.ensure();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.disconnect();
  }

  // The user's Discord user id, and avatar hashes, for the avatar proxy (only people on screen).
  avatarFor(userId: string): string | null {
    const m = this.members.get(userId);
    if (m) return m.avatarHash;
    const msg = this.avatarCache.get(userId);
    return msg === undefined ? null : msg;
  }
  private avatarCache = new Map<string, string>(); // chat authors

  snapshot(): DiscordData {
    const members = Array.from(this.members.values())
      .map(({ avatarHash: _h, ...m }) => ({ ...m, speaking: this.speaking.has(m.id) }))
      .sort((a, b) => (a.bot === b.bot ? a.name.localeCompare(b.name) : a.bot ? 1 : -1));
    return {
      status: this.status,
      message: this.message,
      mute: this.me.mute,
      deaf: this.me.deaf,
      channel: this.channel ? { name: this.channel.name, guild: this.channel.guild } : null,
      members,
      messages: this.messages.slice(-30),
      chat: this.chat,
      at: Date.now(),
    };
  }

  private changed() {
    if (this.changeTimer) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      this.emit("change");
    }, 80);
  }

  private setStatus(s: DiscordData["status"], message = "") {
    if (s === this.status && message === this.message) return;
    this.status = s;
    this.message = message;
    this.changed();
  }

  // ---------- connection ----------

  private async ensure() {
    if (!this.clientId || !this.secret) return this.setStatus("setup");
    if (this.sock || this.connecting) return;
    const tokens = loadTokens(this.clientId);
    if (!tokens) {
      if (this.status !== "error") this.setStatus("connect");
      return;
    }
    this.connecting = true;
    try {
      await this.openPipe();
      await this.signIn(tokens);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== "closed") console.warn("[discord]", msg);
      if (!this.sock && this.status !== "connect" && this.status !== "error") this.setStatus("closed");
    } finally {
      this.connecting = false;
    }
  }

  // From the settings page: ask Discord to let Sidecar in (Discord shows an Authorize dialog).
  async authorize(): Promise<{ ok: boolean; error?: string }> {
    if (!validClientId(this.clientId) || !this.secret) return { ok: false, error: "Enter the Application ID and Client Secret first" };
    if (this.connecting) return { ok: false, error: "Busy, try again in a moment" };
    this.connecting = true;
    try {
      if (!this.sock) await this.openPipe();
      this.setStatus("waiting");
      let scopes = SCOPES;
      let res: any;
      try {
        res = await this.send("AUTHORIZE", { client_id: this.clientId, scopes }, 180_000);
      } catch (err) {
        // Some apps may not be allowed to read messages: carry on without the chat.
        if (!/scope/i.test(String(err))) throw err;
        scopes = SCOPES.filter((s) => s !== "messages.read");
        res = await this.send("AUTHORIZE", { client_id: this.clientId, scopes }, 180_000);
      }
      const tokens = await this.exchange({ grant_type: "authorization_code", code: String(res.code), redirect_uri: REDIRECT_URI }, scopes);
      await this.signIn(tokens);
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (this.status !== "error") this.setStatus(this.sock ? "connect" : msg === "closed" ? "closed" : "error", msg === "closed" ? "" : msg);
      return { ok: false, error: msg === "closed" ? "Discord is not running" : msg };
    } finally {
      this.connecting = false;
    }
  }

  signOut() {
    saveTokens(null);
    this.disconnect();
    this.setStatus(this.clientId && this.secret ? "connect" : "setup");
  }

  private async exchange(params: Record<string, string>, scopes: string[]): Promise<Tokens> {
    const r = await fetch("https://discord.com/api/v10/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.clientId, client_secret: this.secret, ...params }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    const j = (await r.json().catch(() => ({}))) as any;
    if (!r.ok || !j.access_token) {
      const why = j.error_description || j.error || `HTTP ${r.status}`;
      throw new Error(`Discord sign-in failed: ${why}`);
    }
    const t: Tokens = {
      clientId: this.clientId,
      access: j.access_token,
      refresh: j.refresh_token || "",
      expires: Date.now() + (Number(j.expires_in) || 604800) * 1000,
      scopes: typeof j.scope === "string" ? j.scope.split(" ") : scopes,
    };
    saveTokens(t);
    return t;
  }

  private async signIn(tokens: Tokens) {
    let t = tokens;
    if (t.expires - Date.now() < 24 * 3600_000 && t.refresh) {
      try {
        t = await this.exchange({ grant_type: "refresh_token", refresh_token: t.refresh }, t.scopes);
      } catch {
        // try the current token anyway
      }
    }
    let res: any;
    try {
      res = await this.send("AUTHENTICATE", { access_token: t.access });
    } catch (err) {
      if (String(err).includes("closed")) throw err;
      let refreshed: Tokens | null = null;
      if (t.refresh) refreshed = await this.exchange({ grant_type: "refresh_token", refresh_token: t.refresh }, t.scopes).catch(() => null);
      if (!refreshed) {
        saveTokens(null);
        this.setStatus("connect", "Discord sign-in expired: connect again on the settings page");
        throw new Error("sign-in expired");
      }
      res = await this.send("AUTHENTICATE", { access_token: refreshed.access });
      t = refreshed;
    }
    this.authed = true;
    this.chat = t.scopes.includes("messages.read");
    this.me.id = (res && res.user && res.user.id) || "";
    this.setStatus("ok");
    console.log("[discord] connected to the Discord app");
    await this.afterSignIn();
  }

  private async afterSignIn() {
    const vs = await this.send("GET_VOICE_SETTINGS", {}).catch(() => null);
    if (vs) {
      this.me.mute = !!vs.mute;
      this.me.deaf = !!vs.deaf;
    }
    await this.send("SUBSCRIBE", {}, 10_000, "VOICE_SETTINGS_UPDATE").catch(() => {});
    await this.send("SUBSCRIBE", {}, 10_000, "VOICE_CHANNEL_SELECT").catch(() => {});
    const ch = await this.send("GET_SELECTED_VOICE_CHANNEL", {}).catch(() => null);
    if (ch && ch.id) await this.enterChannel(ch);
    this.changed();
  }

  private openPipe(): Promise<void> {
    return new Promise((resolve, reject) => {
      let i = 0;
      const tryNext = () => {
        if (i > 9) return reject(new Error("closed"));
        const sock = net.connect(`\\\\.\\pipe\\discord-ipc-${i++}`);
        const fail = () => {
          sock.destroy();
          tryNext();
        };
        sock.once("error", fail);
        sock.once("connect", () => {
          sock.removeListener("error", fail);
          this.attach(sock);
          this.onReady = (ok, err) => (ok ? resolve() : reject(new Error(err || "Discord refused the connection")));
          this.write(OP_HANDSHAKE, { v: 1, client_id: this.clientId });
          setTimeout(() => {
            if (this.onReady) {
              this.onReady = null;
              this.disconnect();
              reject(new Error("Discord did not answer"));
            }
          }, 10_000);
        });
      };
      tryNext();
    });
  }

  private attach(sock: net.Socket) {
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    sock.on("data", (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d]);
      while (this.buf.length >= 8) {
        const op = this.buf.readInt32LE(0);
        const len = this.buf.readInt32LE(4);
        if (this.buf.length < 8 + len) break;
        const body = this.buf.subarray(8, 8 + len).toString("utf8");
        this.buf = this.buf.subarray(8 + len);
        let msg: any;
        try {
          msg = JSON.parse(body);
        } catch {
          continue;
        }
        this.onFrame(op, msg);
      }
    });
    sock.on("error", () => {});
    sock.on("close", () => {
      if (this.sock !== sock) return;
      this.sock = null;
      const wasOk = this.authed;
      this.reset();
      if (this.onReady) {
        const r = this.onReady;
        this.onReady = null;
        r(false, "closed");
      }
      if (wasOk) console.log("[discord] Discord app closed the connection");
      if (this.status === "ok" || this.status === "waiting") this.setStatus("closed");
      this.changed();
    });
  }

  private reset() {
    this.authed = false;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("closed"));
    }
    this.pending.clear();
    this.channel = null;
    this.members.clear();
    this.speaking.clear();
    this.messages = [];
    this.subs = [];
  }

  private disconnect() {
    const s = this.sock;
    this.sock = null;
    this.reset();
    if (s) s.destroy();
  }

  private write(op: number, obj: unknown) {
    if (!this.sock) return;
    const body = Buffer.from(JSON.stringify(obj), "utf8");
    const head = Buffer.alloc(8);
    head.writeInt32LE(op, 0);
    head.writeInt32LE(body.length, 4);
    this.sock.write(Buffer.concat([head, body]));
  }

  private send(cmd: string, args: object, timeout = 10_000, evt?: string): Promise<any> {
    if (!this.sock) return Promise.reject(new Error("closed"));
    const nonce = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(nonce);
        reject(new Error(cmd === "AUTHORIZE" ? "No answer: approve Sidecar in the Discord window" : `Discord did not answer ${cmd}`));
      }, timeout);
      this.pending.set(nonce, { resolve, reject, timer });
      this.write(OP_FRAME, evt ? { cmd, args, evt, nonce } : { cmd, args, nonce });
    });
  }

  private onFrame(op: number, msg: any) {
    if (op === OP_PING) return this.write(OP_PONG, msg);
    if (op === OP_CLOSE) {
      const why = (msg && msg.message) || "Discord closed the connection";
      if (this.onReady) {
        const r = this.onReady;
        this.onReady = null;
        r(false, why);
      }
      this.setStatus("error", why);
      this.disconnect();
      return;
    }
    if (op !== OP_FRAME || !msg) return;
    if (msg.cmd === "DISPATCH" && msg.evt === "READY") {
      if (this.onReady) {
        const r = this.onReady;
        this.onReady = null;
        r(true);
      }
      return;
    }
    if (msg.nonce && this.pending.has(msg.nonce)) {
      const p = this.pending.get(msg.nonce)!;
      this.pending.delete(msg.nonce);
      clearTimeout(p.timer);
      if (msg.evt === "ERROR") p.reject(new Error((msg.data && msg.data.message) || "Discord error"));
      else p.resolve(msg.data);
      return;
    }
    if (msg.cmd === "DISPATCH") this.onEvent(msg.evt, msg.data || {});
  }

  // ---------- voice channel ----------

  private async enterChannel(ch: any) {
    await this.leaveChannel();
    this.channel = { id: String(ch.id), name: String(ch.name || "Voice"), guildId: String(ch.guild_id || ""), guild: "" };
    for (const vs of ch.voice_states || []) this.upsert(vs);
    this.messages = (ch.messages || []).map((m: any) => this.toMessage(m)).filter(Boolean) as DiscordMessage[];
    this.changed();
    const args = { channel_id: this.channel.id };
    const evts = ["VOICE_STATE_CREATE", "VOICE_STATE_UPDATE", "VOICE_STATE_DELETE", "SPEAKING_START", "SPEAKING_STOP"];
    if (this.chat) evts.push("MESSAGE_CREATE", "MESSAGE_UPDATE", "MESSAGE_DELETE");
    for (const evt of evts) {
      try {
        await this.send("SUBSCRIBE", args, 10_000, evt);
        this.subs.push({ evt, args });
      } catch (err) {
        if (evt.startsWith("MESSAGE_")) this.chat = false;
      }
    }
    if (this.chat && !this.messages.length) {
      const full = await this.send("GET_CHANNEL", args).catch(() => null);
      if (full && full.messages) this.messages = full.messages.map((m: any) => this.toMessage(m)).filter(Boolean) as DiscordMessage[];
    }
    if (this.channel.guildId) {
      const g = await this.send("GET_GUILD", { guild_id: this.channel.guildId }).catch(() => null);
      if (g && this.channel) this.channel.guild = String(g.name || "");
    }
    this.changed();
  }

  private async leaveChannel() {
    const subs = this.subs;
    this.subs = [];
    this.channel = null;
    this.members.clear();
    this.speaking.clear();
    this.messages = [];
    for (const s of subs) await this.send("UNSUBSCRIBE", s.args, 5_000, s.evt).catch(() => {});
  }

  private upsert(vs: any) {
    const u = vs && vs.user;
    if (!u || !u.id) return;
    const v = vs.voice_state || {};
    const id = String(u.id);
    this.members.set(id, {
      id,
      name: String(vs.nick || u.global_name || u.username || "Someone"),
      avatarHash: u.avatar ? String(u.avatar) : "",
      avatar: !!u.avatar,
      bot: !!u.bot,
      me: id === this.me.id,
      speaking: false,
      muted: !!(v.mute || v.self_mute || v.suppress),
      deaf: !!(v.deaf || v.self_deaf),
      localMute: !!vs.mute,
      volume: Math.round(typeof vs.volume === "number" ? vs.volume : 100),
    });
  }

  private toMessage(m: any): DiscordMessage | null {
    if (!m || !m.id) return null;
    const a = m.author || {};
    const text = String(m.content || "").replace(/\s+/g, " ").trim().slice(0, 300);
    const extra = (m.attachments && m.attachments.length) || (m.embeds && m.embeds.length) ? (text ? " 📎" : "📎 attachment") : "";
    if (a.id) this.avatarCache.set(String(a.id), a.avatar ? String(a.avatar) : "");
    if (this.avatarCache.size > 300) this.avatarCache.delete(this.avatarCache.keys().next().value as string);
    return {
      id: String(m.id),
      author: String(m.nick || a.global_name || a.username || "Someone"),
      authorId: String(a.id || ""),
      avatar: !!a.avatar,
      bot: !!a.bot,
      text: text + extra,
      at: m.timestamp ? Date.parse(m.timestamp) || Date.now() : Date.now(),
    };
  }

  private onEvent(evt: string, d: any) {
    switch (evt) {
      case "VOICE_SETTINGS_UPDATE":
        if (typeof d.mute === "boolean") this.me.mute = d.mute;
        if (typeof d.deaf === "boolean") this.me.deaf = d.deaf;
        break;
      case "VOICE_CHANNEL_SELECT":
        if (!d.channel_id) void this.leaveChannel().then(() => this.changed());
        else if (!this.channel || this.channel.id !== String(d.channel_id)) {
          void this.send("GET_CHANNEL", { channel_id: String(d.channel_id) })
            .then((ch) => (ch ? this.enterChannel(ch) : undefined))
            .catch(() => {});
        }
        break;
      case "VOICE_STATE_CREATE":
      case "VOICE_STATE_UPDATE":
        this.upsert(d);
        break;
      case "VOICE_STATE_DELETE":
        if (d.user) {
          this.members.delete(String(d.user.id));
          this.speaking.delete(String(d.user.id));
        }
        break;
      case "SPEAKING_START":
        if (d.user_id) this.speaking.add(String(d.user_id));
        break;
      case "SPEAKING_STOP":
        if (d.user_id) this.speaking.delete(String(d.user_id));
        break;
      case "MESSAGE_CREATE": {
        const m = this.toMessage(d.message);
        if (m && !this.messages.some((x) => x.id === m.id)) this.messages.push(m);
        if (this.messages.length > 60) this.messages = this.messages.slice(-30);
        break;
      }
      case "MESSAGE_UPDATE": {
        const m = this.toMessage(d.message);
        if (m) this.messages = this.messages.map((x) => (x.id === m.id ? m : x));
        break;
      }
      case "MESSAGE_DELETE":
        if (d.message) this.messages = this.messages.filter((x) => x.id !== String(d.message.id));
        break;
      default:
        return;
    }
    this.changed();
  }

  // ---------- actions from the Car Thing ----------

  async action(op: string, user?: string, level?: number): Promise<{ ok: boolean; message?: string; error?: string }> {
    if (!this.authed) return { ok: false, error: "Discord is not connected" };
    try {
      if (op === "mute" || op === "deaf") {
        const next = op === "mute" ? !this.me.mute : !this.me.deaf;
        const r = await this.send("SET_VOICE_SETTINGS", { [op]: next });
        this.me.mute = r && typeof r.mute === "boolean" ? r.mute : op === "mute" ? next : this.me.mute;
        this.me.deaf = r && typeof r.deaf === "boolean" ? r.deaf : op === "deaf" ? next : this.me.deaf;
        this.changed();
        if (op === "mute") return { ok: true, message: this.me.mute ? "Discord mic muted" : "Discord mic on" };
        return { ok: true, message: this.me.deaf ? "Discord deafened" : "Discord sound on" };
      }
      const m = user ? this.members.get(user) : undefined;
      if (!m || m.me) return { ok: false, error: "Not in your voice channel" };
      if (op === "volume") {
        const v = Math.max(0, Math.min(200, Math.round(Number(level))));
        if (!Number.isFinite(v)) return { ok: false, error: "Bad volume" };
        const r = await this.send("SET_USER_VOICE_SETTINGS", { user_id: m.id, volume: v });
        m.volume = Math.round(r && typeof r.volume === "number" ? r.volume : v);
        this.changed();
        return { ok: true };
      }
      if (op === "localmute") {
        const r = await this.send("SET_USER_VOICE_SETTINGS", { user_id: m.id, mute: !m.localMute });
        m.localMute = r && typeof r.mute === "boolean" ? r.mute : !m.localMute;
        this.changed();
        return { ok: true, message: m.localMute ? `${m.name} muted for you` : `${m.name} unmuted` };
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    return { ok: false, error: "Unknown Discord action" };
  }
}
