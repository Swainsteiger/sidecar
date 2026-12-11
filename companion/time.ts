// UTC offsets (minutes east) from a week ago to a month ahead, so the Car Thing can show local times
// correctly even across a DST change. Each entry is [from epoch ms, offset]; the first starts at 0.
export function tzOffsets(nowMs = Date.now()): [number, number][] {
  const HOUR = 3600_000;
  const startMs = Math.floor(nowMs / HOUR) * HOUR - 8 * 24 * HOUR;
  const out: [number, number][] = [];
  let prev: number | undefined;
  for (let t = startMs; t <= nowMs + 32 * 24 * HOUR; t += HOUR / 4) {
    const off = -new Date(t).getTimezoneOffset();
    if (off !== prev) {
      out.push([out.length ? t : 0, off]);
      prev = off;
    }
  }
  return out;
}
