// Data shapes shared by the PC companion (companion/) and the Car Thing screen (ui/).
// The companion streams these over Server-Sent Events: event name = the key of Payloads.

export interface GpuStats {
  name: string;
  util: number; // %
  temp: number; // °C
  vramUsed: number; // GB
  vramTotal: number; // GB
  power?: number; // W
}

export interface StatsData {
  cpu: number; // % across all cores
  cpuName: string;
  ramUsed: number; // GB
  ramTotal: number; // GB
  disk?: number; // % used on the system drive
  gpu?: GpuStats;
  latency?: number | null; // ms to 1.1.1.1, null when unreachable
  at: number; // epoch ms
}

export interface WeatherHour {
  t: number; // epoch s
  temp: number;
  code: number;
  precip: number; // % chance
}

export interface WeatherDay {
  t: number; // epoch s (local midnight)
  hi: number;
  lo: number;
  code: number;
  precip: number;
}

export interface WeatherData {
  place: string;
  units: "metric" | "imperial";
  now: { temp: number; feels: number; code: number; isDay: boolean; wind: number; humidity: number };
  hourly: WeatherHour[];
  daily: WeatherDay[];
  error?: string;
  at: number;
}

export interface CalEvent {
  title: string;
  loc: string;
  start: number; // epoch s
  end: number; // epoch s
  allDay: boolean;
  cal: string;
}

export interface CalendarData {
  events: CalEvent[];
  configured: boolean;
  error?: string;
  at: number;
}

export interface LimitWindow {
  pct: number;
  reset: number; // epoch s
}

export interface ClaudeData {
  found: boolean; // a Claude Code projects folder exists
  limits: { fiveHour?: LimitWindow; sevenDay?: LimitWindow; updated?: number };
  today: { tokens: number; output: number; messages: number; lastHour?: number };
  block: { active: boolean; start?: number; reset?: number; tokens?: number; messages?: number };
  days: number[]; // tokens per day, oldest first, last entry is today
  models: { name: string; tokens: number }[];
  lastActive: number; // epoch s
  at: number;
}

export interface ClaudeAlert {
  kind: "permission" | "input";
  message: string;
  project: string;
  at: number;
}

export type ShortcutKind = "lock" | "micmute" | "mute" | "volup" | "voldown" | "playpause" | "next" | "prev" | "brightup" | "brightdown" | "open" | "run";

export interface ShortcutTile {
  label: string; // "" = empty slot
  kind: ShortcutKind;
}

export interface MediaData {
  app: string;
  title: string;
  artist: string;
  album: string;
  playing: boolean;
  pos: number; // s
  dur: number; // s
  artVersion: number; // fetch /art?v=<n> when it changes; 0 = no cover
  shuffle: boolean | null; // null: the player can't shuffle
  at: number;
}

export interface AudioData {
  micMuted: boolean | null; // null: no device
  spkMuted: boolean | null;
  volume: number | null;
  musicVolume: number | null; // the music app's own volume (Volume Mixer), not the PC's
}

export interface NetworkData {
  online: boolean;
  latency: number | null;
  jitter: number | null;
  loss: number;
  history: (number | null)[];
  down: number; // bytes/s
  up: number;
  todayDown: number;
  todayUp: number;
  monthDown: number;
  monthUp: number;
  uptime: number;
  lastDrop: number;
  speedtest: { running: boolean; mbps?: number; at?: number; error?: string };
  at: number;
}

export interface SteamGame {
  id: number;
  name: string;
  lastPlayed: number;
  minutes: number;
  minutes2wk: number;
}

export interface SteamData {
  found: boolean;
  playing: { id: number; name: string; since: number } | null;
  recent: SteamGame[];
  at: number;
}

// The game running now (Steam), measured on the PC.
export interface GameData {
  process: string;
  cpu: number | null; // % of the whole CPU
  ramGB: number;
  ping: number | null; // ms, lowest round trip to the servers it has TCP connections to
  pingHistory: (number | null)[];
  server: string;
  connections: number;
  fps: { avg: number; low1: number; frameMs: number } | null; // needs PresentMon
  fpsStatus: "ok" | "missing" | "denied" | "idle" | "error"; // denied: needs admin or Performance Log Users
  at: number;
}

export interface GithubData {
  configured: boolean;
  user: string;
  weeks: number[][];
  total: number;
  streak: number;
  longest: number;
  bestDay: number;
  thisWeek: number;
  lastWeek: number;
  split: { commits: number; prs: number; reviews: number; issues: number };
  topRepos: { name: string; commits: number }[];
  error?: string;
  at: number;
}

export type PageId = "home" | "pc" | "claude" | "calendar" | "weather" | "media" | "network" | "shortcuts" | "steam" | "github" | "discord";

export interface ConfigData {
  clock24: boolean;
  units: "metric" | "imperial";
  pages: PageId[]; // pages to show, in rail order
  presets: PageId[]; // top buttons 1-4
  brightness: number; // Car Thing screen, % of full
  night: boolean; // night hours: brightness changes apply to the night level
  build: number; // changes when the screen code is rebuilt: the Car Thing reloads
  // The Car Thing's own clock and time zone can't be trusted, so the PC sends its time and its
  // UTC offsets: [from epoch ms, minutes east of UTC], covering the past week and the next month.
  serverNow: number;
  tz: [number, number][];
}

export interface ActionResult {
  ok: boolean;
  error?: string;
  message?: string; // shown in the toast, e.g. "Mic muted"
}

export interface Payloads {
  config: ConfigData;
  stats: StatsData;
  weather: WeatherData | null; // null: no city set
  calendar: CalendarData;
  claude: ClaudeData;
  alerts: ClaudeAlert[];
  media: MediaData | null; // null: nothing playing
  audio: AudioData;
  network: NetworkData;
  shortcuts: ShortcutTile[];
  steam: SteamData;
  game: GameData | null;
  github: GithubData;
  discord: DiscordData;
}

// What the Car Thing posts to /api/action.
export type Action =
  | { action: "shortcut"; index: number }
  | { action: "media"; cmd: "playpause" | "next" | "prev" | "volup" | "voldown" | "micmute" | "mute" | "shuffle" | "startmusic" | "musicup" | "musicdown" }
  | { action: "steam"; id: number }
  | { action: "speedtest" }
  | { action: "brightness"; step?: number; level?: number } // step/level in %
  | { action: "discord"; op: "mute" | "deaf" | "volume" | "localmute"; user?: string; level?: number }; // level 0-200 %

// Discord (local connection to the Discord app on the PC). No tokens or ids beyond user ids.
export interface DiscordMember {
  id: string;
  name: string;
  avatar: boolean; // has a picture at /discord/avatar/<id>
  bot: boolean;
  me: boolean;
  speaking: boolean;
  muted: boolean; // muted by themselves or the server
  deaf: boolean;
  localMute: boolean; // muted for this user only
  volume: number; // 0-200 %, for this user only
}

export interface DiscordMessage {
  id: string;
  author: string;
  authorId: string;
  avatar: boolean;
  bot: boolean;
  text: string;
  at: number;
}

export interface DiscordData {
  // setup: no app details yet; connect: needs Connect on the settings page; waiting: Authorize
  // dialog open in Discord; closed: Discord not running; ok: connected; error: see message
  status: "setup" | "connect" | "waiting" | "closed" | "ok" | "error";
  message: string;
  mute: boolean;
  deaf: boolean;
  channel: { name: string; guild: string } | null;
  members: DiscordMember[];
  messages: DiscordMessage[];
  chat: boolean; // allowed to read chat
  at: number;
}
