// Inline SVG icons (the Car Thing may not have an emoji font). All use currentColor.

const svg = (body: string, cls = "icon") =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const SUN = '<circle cx="12" cy="12" r="4.5"/><path d="M12 1.5v2.5M12 20v2.5M4.6 4.6l1.8 1.8M17.6 17.6l1.8 1.8M1.5 12H4M20 12h2.5M4.6 19.4l1.8-1.8M17.6 6.4l1.8-1.8"/>';
const MOON = '<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/>';
const CLOUD = '<path d="M7 18.5h10a4.5 4.5 0 0 0 .6-8.96A6 6 0 0 0 6.1 11 3.75 3.75 0 0 0 7 18.5z"/>';
const SMALL_CLOUD = '<path d="M9 20h8.5a3.5 3.5 0 0 0 .4-6.98A4.8 4.8 0 0 0 8.7 14 3 3 0 0 0 9 20z"/>';

export const icons = {
  sun: svg(SUN),
  moon: svg(MOON),
  partlyDay: svg('<circle cx="8" cy="8" r="3.5"/><path d="M8 1.5v1.5M2.5 8H1.5M3.4 3.4l1 1M12.6 3.4l-1 1"/>' + SMALL_CLOUD),
  partlyNight: svg('<path d="M12 9.5A5 5 0 1 1 5.5 3a4 4 0 0 0 6.5 6.5z"/>' + SMALL_CLOUD),
  cloud: svg(CLOUD),
  fog: svg('<path d="M3 9h18M5 13h14M3 17h18M7 21h10"/>'),
  drizzle: svg('<path d="M7 14.5h10a4 4 0 0 0 .5-7.97A5.5 5.5 0 0 0 6.6 8 3.3 3.3 0 0 0 7 14.5z"/><path d="M8 18v1M12 18v1M16 18v1M10 21v.5M14 21v.5"/>'),
  rain: svg('<path d="M7 14.5h10a4 4 0 0 0 .5-7.97A5.5 5.5 0 0 0 6.6 8 3.3 3.3 0 0 0 7 14.5z"/><path d="M8 17l-1 4M12 17l-1 4M16 17l-1 4"/>'),
  snow: svg('<path d="M7 14.5h10a4 4 0 0 0 .5-7.97A5.5 5.5 0 0 0 6.6 8 3.3 3.3 0 0 0 7 14.5z"/><path d="M8 18.5h.01M12 18.5h.01M16 18.5h.01M10 21.5h.01M14 21.5h.01" stroke-width="3"/>'),
  thunder: svg('<path d="M7 14.5h10a4 4 0 0 0 .5-7.97A5.5 5.5 0 0 0 6.6 8 3.3 3.3 0 0 0 7 14.5z"/><path d="M13 14l-3 4.5h4l-3 4.5"/>'),
  unknown: svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5h.01"/>'),

  calendar: svg('<rect x="3" y="4.5" width="18" height="17" rx="2"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/>'),
  pin: svg('<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>'),
  wind: svg('<path d="M3 8h11a3 3 0 1 0-3-3M3 12h16a3 3 0 1 1-3 3M3 16h8"/>'),
  drop: svg('<path d="M12 2.5s6.5 7.2 6.5 12a6.5 6.5 0 0 1-13 0c0-4.8 6.5-12 6.5-12z"/>'),
  umbrella: svg('<path d="M12 3a9 9 0 0 1 9 9H3a9 9 0 0 1 9-9zM12 12v7a2 2 0 0 0 4 0"/>'),
  cpu: svg('<rect x="6" y="6" width="12" height="12" rx="1.5"/><rect x="9.5" y="9.5" width="5" height="5"/><path d="M9 2.5v3M15 2.5v3M9 18.5v3M15 18.5v3M2.5 9h3M2.5 15h3M18.5 9h3M18.5 15h3"/>'),
  gpu: svg('<rect x="2" y="6" width="20" height="12" rx="1.5"/><circle cx="9" cy="12" r="3"/><path d="M15.5 10h3M15.5 14h3M5 18v2.5"/>'),
  ram: svg('<rect x="2" y="7" width="20" height="10" rx="1"/><path d="M6 10.5v3M10 10.5v3M14 10.5v3M18 10.5v3M5 17v2.5M19 17v2.5"/>'),
  disk: svg('<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>'),
  ping: svg('<path d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0M12 19.5h.01"/>'),
  temp: svg('<path d="M14 14.8V4.5a2 2 0 0 0-4 0v10.3a4 4 0 1 0 4 0z"/>'),
  spark: svg('<path d="M12 2.5l1.9 6.1 6.1 1.9-6.1 1.9L12 18.5l-1.9-6.1L4 10.5l6.1-1.9z"/><path d="M19 17l.7 2.3L22 20l-2.3.7L19 23l-.7-2.3L16 20l2.3-.7z"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),

  lock: svg('<rect x="4.5" y="10.5" width="15" height="11" rx="2"/><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5"/>'),
  micmute: svg('<rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 11.2 4.5M18.5 11v0M12 17.5V21M8.5 21h7M3 3l18 18"/>'),
  mute: svg('<path d="M11 5L6 9H3v6h3l5 4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>'),
  volup: svg('<path d="M11 5L6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>'),
  voldown: svg('<path d="M11 5L6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/>'),
  playpause: svg('<path d="M4 5l9 7-9 7z"/><path d="M16 5v14M20 5v14"/>'),
  next: svg('<path d="M5 5l10 7-10 7z"/><path d="M19 5v14"/>'),
  prev: svg('<path d="M19 5L9 12l10 7z"/><path d="M5 5v14"/>'),
  open: svg('<path d="M14 3.5h6.5V10M20.5 3.5L11 13M18 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/>'),
  run: svg('<rect x="2.5" y="4" width="19" height="16" rx="2"/><path d="M6.5 9.5l3 2.5-3 2.5M12 15h5"/>'),
  brightup: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>'),
  brightdown: svg('<circle cx="12" cy="12" r="3.5"/><path d="M12 5.5v1M12 17.5v1M5.5 12h1M17.5 12h1M7.4 7.4l.7.7M15.9 15.9l.7.7M7.4 16.6l.7-.7M15.9 8.1l.7-.7"/>'),
  discord: svg('<path d="M8.5 5.5c-1.6.3-3 .8-4.3 1.6C2.5 9.9 2 12.7 2.2 15.4c1.6 1.2 3.2 1.9 4.7 2.3l1-1.6M15.5 5.5c1.6.3 3 .8 4.3 1.6 1.7 2.8 2.2 5.6 2 8.3-1.6 1.2-3.2 1.9-4.7 2.3l-1-1.6M7 15.5c3.2 1.4 6.8 1.4 10 0M8.5 5.5l.6 1.2c1.9-.4 4-.4 5.8 0l.6-1.2"/><circle cx="9" cy="12" r="1.3"/><circle cx="15" cy="12" r="1.3"/>'),
  headphones: svg('<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4.5" height="6.5" rx="1.5"/><rect x="16.5" y="14" width="4.5" height="6.5" rx="1.5"/>'),
  deaf: svg('<path d="M4 15v-3a8 8 0 0 1 13.2-6.1M20 12v3"/><rect x="3" y="14" width="4.5" height="6.5" rx="1.5"/><rect x="16.5" y="14" width="4.5" height="6.5" rx="1.5"/><path d="M3 3l18 18"/>'),
  home: svg('<path d="M3.5 10.5L12 3.5l8.5 7V20a1 1 0 0 1-1 1H15v-6.5H9V21H4.5a1 1 0 0 1-1-1z"/>'),
  music: svg('<path d="M9 18V5.5l11-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>'),
  grid: svg('<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>'),
  gamepad: svg('<path d="M7 7.5h10a5 5 0 0 1 4.8 6.4l-1 3.4a2.5 2.5 0 0 1-4.2 1L14.5 16h-5l-2.1 2.3a2.5 2.5 0 0 1-4.2-1l-1-3.4A5 5 0 0 1 7 7.5z"/><path d="M8 10.5v3M6.5 12h3"/><path d="M15.5 11.5h.01M17.5 13h.01" stroke-width="2.6"/>'),
  github: svg('<circle cx="6" cy="5.5" r="2.2"/><circle cx="6" cy="18.5" r="2.2"/><circle cx="18" cy="8.5" r="2.2"/><path d="M6 7.7v8.6M18 10.7c0 4-6 3-11 5.8"/>'),
  wifi: svg('<path d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0"/><path d="M12 19.5h.01" stroke-width="3"/>'),
  shuffle: svg('<path d="M3 7h3.5c2.5 0 4 1.5 5.5 5s3 5 5.5 5H21"/><path d="M3 17h3.5c1.4 0 2.5-.5 3.4-1.5M14.1 8.5C15 7.5 16.1 7 17.5 7H21"/><path d="M18 4l3 3-3 3M18 14l3 3-3 3"/>'),
  play: svg('<path d="M7 4.5v15l12.5-7.5z" fill="currentColor"/>'),
  pause: svg('<rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor"/><rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor"/>'),
  mic: svg('<rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/>'),
  speaker: svg('<path d="M11 5L6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>'),
  down: svg('<path d="M12 4v15M6 13l6 6 6-6"/>'),
  up: svg('<path d="M12 20V5M6 11l6-6 6 6"/>'),
  bolt: svg('<path d="M13 2.5L4.5 13.5H12l-1 8 8.5-11H12z"/>'),
  fire: svg('<path d="M12 21.5c-4 0-7-2.8-7-6.8 0-3.6 2.6-5.6 4-8.7.4 2 1.6 3.2 2.8 3.7C12 6.5 13.5 4 15.5 2.5c-.3 3 1.3 5 2.4 6.6.9 1.4 1.1 2.6 1.1 3.9 0 5-3 8.5-7 8.5z"/>'),
  check: svg('<path d="M4.5 12.5l5 5 10-11"/>'),
  alert: svg('<circle cx="12" cy="12" r="9.5"/><path d="M12 7v6M12 16.5h.01"/>'),
};

// WMO weather codes from Open-Meteo.
export function weatherIcon(code: number, isDay = true): string {
  if (code === 0) return isDay ? icons.sun : icons.moon;
  if (code === 1 || code === 2) return isDay ? icons.partlyDay : icons.partlyNight;
  if (code === 3) return icons.cloud;
  if (code === 45 || code === 48) return icons.fog;
  if (code >= 51 && code <= 57) return icons.drizzle;
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return icons.rain;
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return icons.snow;
  if (code >= 95) return icons.thunder;
  return icons.unknown;
}

export function weatherText(code: number): string {
  if (code === 0) return "Clear";
  if (code === 1) return "Mostly clear";
  if (code === 2) return "Partly cloudy";
  if (code === 3) return "Cloudy";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 57) return "Drizzle";
  if (code >= 61 && code <= 65) return "Rain";
  if (code === 66 || code === 67) return "Freezing rain";
  if (code >= 71 && code <= 77) return "Snow";
  if (code >= 80 && code <= 82) return "Showers";
  if (code === 85 || code === 86) return "Snow showers";
  if (code >= 95) return "Thunderstorm";
  return "—";
}
