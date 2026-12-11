// Weather from Open-Meteo (no API key). The city setting is geocoded once and cached.

import type { WeatherData } from "../shared/types.ts";

interface Place {
  lat: number;
  lon: number;
  name: string;
}

const geoCache = new Map<string, Place>();

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "sidecar-deskthing-app" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export function parseLatLon(city: string): Place | null {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(city);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon, name: `${lat.toFixed(2)}, ${lon.toFixed(2)}` };
}

async function geocode(city: string): Promise<Place> {
  const direct = parseLatLon(city);
  if (direct) return direct;
  const key = city.toLowerCase();
  const cached = geoCache.get(key);
  if (cached) return cached;
  // "Paris, FR" → search "Paris" and prefer a result whose country or region matches "FR".
  const [name, ...rest] = city.split(",").map((s) => s.trim());
  const hint = rest.join(" ").toLowerCase();
  const data = await getJson(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=${hint ? 10 : 1}&format=json`
  );
  const results: any[] = data?.results || [];
  if (!results.length) throw new Error(`City "${city}" not found`);
  const pick =
    (hint &&
      results.find((r) =>
        [r.country_code, r.country, r.admin1].some((x: string | undefined) => x && x.toLowerCase().startsWith(hint))
      )) ||
    results[0];
  const place = { lat: pick.latitude, lon: pick.longitude, name: pick.name };
  geoCache.set(key, place);
  return place;
}

export async function fetchWeather(city: string, units: "metric" | "imperial"): Promise<WeatherData> {
  const place = await geocode(city);
  const params = new URLSearchParams({
    latitude: String(place.lat),
    longitude: String(place.lon),
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m",
    hourly: "temperature_2m,weather_code,precipitation_probability",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    timezone: "auto",
    forecast_days: "6",
    timeformat: "unixtime",
  });
  if (units === "imperial") {
    params.set("temperature_unit", "fahrenheit");
    params.set("wind_speed_unit", "mph");
  }
  const d = await getJson(`https://api.open-meteo.com/v1/forecast?${params}`);
  return toWeatherData(d, place.name, units);
}

export function toWeatherData(d: any, place: string, units: "metric" | "imperial", nowMs = Date.now()): WeatherData {
  const nowS = nowMs / 1000;
  const c = d.current || {};
  const h = d.hourly || {};
  const hourly: WeatherData["hourly"] = [];
  const times: number[] = h.time || [];
  for (let i = 0; i < times.length && hourly.length < 24; i++) {
    if (times[i] + 3600 <= nowS) continue; // keep the current hour onward
    hourly.push({
      t: times[i],
      temp: h.temperature_2m?.[i] ?? 0,
      code: h.weather_code?.[i] ?? 0,
      precip: h.precipitation_probability?.[i] ?? 0,
    });
  }
  const dl = d.daily || {};
  const daily: WeatherData["daily"] = (dl.time || []).slice(0, 6).map((t: number, i: number) => ({
    t,
    hi: dl.temperature_2m_max?.[i] ?? 0,
    lo: dl.temperature_2m_min?.[i] ?? 0,
    code: dl.weather_code?.[i] ?? 0,
    precip: dl.precipitation_probability_max?.[i] ?? 0,
  }));
  return {
    place,
    units,
    now: {
      temp: c.temperature_2m ?? 0,
      feels: c.apparent_temperature ?? 0,
      code: c.weather_code ?? 0,
      isDay: c.is_day !== 0,
      wind: c.wind_speed_10m ?? 0,
      humidity: c.relative_humidity_2m ?? 0,
    },
    hourly,
    daily,
    at: nowMs,
  };
}
