/**
 * Dates, timestamps and time zones for recipes.
 *
 * Three kinds of text are read:
 *   2026-12-01                    a calendar date
 *   2026-12-01T09:30              a wall-clock time, in the tool's own zone
 *   2026-12-01T09:30:00Z, +02:00  an instant
 * A recipe may carry a zone (set by FORGE, never by the model). Instants are
 * then seen on that zone's calendar, so "today" and "due tomorrow" follow the
 * person's day. Without a zone the date written in the text is used as is.
 * The clock is always the run's `now`, so every result can be replayed.
 */
import type { Json } from "../table";
import { dayText, describe, toDay, toText, ValueError } from "./values";

export type Clock = { now: string; zone?: string };

const MINUTE = 60_000;
const DAY = 86_400_000;
const STAMP = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s?(Z|[+-]\d{2}:?\d{2})?)?$/i;

const zones = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = zones.get(zone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    } catch {
      throw new ValueError(`"${zone.slice(0, 40)}" is not a time zone; use a name such as America/Toronto`);
    }
    zones.set(zone, f);
  }
  return f;
}

export function isZone(zone: string): boolean {
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}

/** The zone's wall clock at an instant, written as if it were UTC milliseconds. */
export function wallAt(instant: number, zone = "UTC"): number {
  if (zone === "UTC") return instant;
  const p: Record<string, number> = {};
  for (const { type, value } of formatter(zone).formatToParts(instant)) if (type !== "literal") p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) + (((instant % 1000) + 1000) % 1000);
}

/**
 * The instant a wall-clock time names. In the repeated hour of autumn it is
 * the first of the two; a time skipped in spring moves forward by the gap.
 */
export function instantOf(wall: number, zone = "UTC"): number {
  if (zone === "UTC") return wall;
  const before = wallAt(wall - DAY, zone) - (wall - DAY);
  const after = wallAt(wall + DAY, zone) - (wall + DAY);
  for (const offset of before === after ? [before] : [before, after]) if (wallAt(wall - offset, zone) === wall) return wall - offset;
  return wall - before;
}

export type Moment = {
  /** wall-clock reading as UTC milliseconds, in the moment's own offset */
  wall: number;
  hasTime: boolean;
  /** minutes ahead of UTC, when the text says */
  offset?: number;
  style?: "Z" | "offset";
};

export function parseMoment(value: Json): Moment | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new ValueError(`${describe(value)} is not a date or time`);
  const t = value.trim();
  if (!t) return null;
  const m = STAMP.exec(t);
  if (!m || m[4] === undefined) return { wall: toDay(t)! * DAY, hasTime: false };
  const day = toDay(`${m[1]}-${m[2]}-${m[3]}`)!;
  const [h, mi, s] = [Number(m[4]), Number(m[5]), Number(m[6] ?? 0)];
  if (h > 23 || mi > 59 || s > 59) throw new ValueError(`"${t.slice(0, 40)}" is not a real time`);
  const wall = day * DAY + h * 3_600_000 + mi * MINUTE + s * 1000 + Math.trunc(Number(`0.${m[7] ?? 0}`) * 1000);
  if (!m[8]) return { wall, hasTime: true };
  if (/^z$/i.test(m[8])) return { wall, hasTime: true, offset: 0, style: "Z" };
  const [oh, om] = [Number(m[8].slice(1, 3)), Number(m[8].slice(-2))];
  if (oh > 14 || om > 59) throw new ValueError(`"${t.slice(0, 40)}" has an impossible time zone offset`);
  return { wall, hasTime: true, offset: (m[8][0] === "-" ? -1 : 1) * (oh * 60 + om), style: "offset" };
}

export function instant(m: Moment, zone?: string): number {
  return m.offset !== undefined ? m.wall - m.offset * MINUTE : instantOf(m.wall, zone);
}

/** Wall-clock reading in the recipe's zone (or as written, when it has none). */
export function localWall(m: Moment, zone?: string): number {
  return m.offset === undefined || !zone ? m.wall : wallAt(instant(m, zone), zone);
}

const two = (n: number) => String(n).padStart(2, "0");
const clockText = (wall: number) => new Date(wall).toISOString().slice(0, 19);
function offsetText(minutes: number) {
  const a = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${two(Math.floor(a / 60))}:${two(a % 60)}`;
}

/** Write an instant the way `like` was written. */
function writeLike(at: number, like: Moment, zone?: string): string {
  if (like.style === "Z") return clockText(at) + "Z";
  if (like.offset !== undefined) return clockText(at + like.offset * MINUTE) + offsetText(like.offset);
  return clockText(wallAt(at, zone));
}

/** Calendar day (days since 1970) of a date or timestamp, in the recipe's zone. */
export function dayOf(value: Json, clock: Clock): number | null {
  if (!clock.zone) return toDay(value);
  const m = parseMoment(value);
  return m && Math.floor(localWall(m, clock.zone) / DAY);
}

export const today = (clock: Clock): number => dayOf(clock.now, clock)!;

export function nowText(clock: Clock): string {
  const at = Date.parse(clock.now);
  if (!clock.zone || clock.zone === "UTC") return clockText(at) + "Z";
  const wall = wallAt(at, clock.zone);
  return clockText(wall) + offsetText(Math.round((wall - at) / MINUTE));
}

export function timeOfDay(value: Json, clock: Clock): string | null {
  const m = parseMoment(value);
  if (!m) return null;
  if (!m.hasTime) throw new ValueError(`${describe(value)} is a date without a time`);
  return clockText(localWall(m, clock.zone)).slice(11, 16);
}

const HOUR_MINUTE = /^([01]?\d|2[0-4]):([0-5]\d)(?::([0-5]\d))?$/;
/** Minutes after midnight for a bare time such as 9:30, or null. */
export function clockMinutes(v: Json): number | null {
  const m = typeof v === "string" ? HOUR_MINUTE.exec(v.trim()) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) + Number(m[3] ?? 0) / 60 : null;
}

/** Between two bare times, an earlier end is on the next day: 22:00 to 06:00 is eight hours. */
export function minutesBetween(a: Json, b: Json, clock: Clock): number | null {
  const [from, to] = [clockMinutes(a), clockMinutes(b)];
  if (from !== null && to !== null) return to - from + (to < from ? 1440 : 0);
  const x = parseMoment(a),
    y = parseMoment(b);
  return x && y ? (instant(y, clock.zone) - instant(x, clock.zone)) / MINUTE : null;
}

export function addMinutes(value: Json, minutes: number | null, clock: Clock): string | null {
  if (minutes === null) return null;
  // A bare time, 09:00, goes round the clock.
  const at = clockMinutes(value);
  if (at !== null) {
    const t = (((Math.floor(at + minutes + 1e-9) % 1440) + 1440) % 1440);
    return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
  }
  const m = parseMoment(value);
  if (!m) return null;
  return writeLike(instant(m, clock.zone) + minutes * MINUTE, m, clock.zone);
}

export function inZone(value: Json, zone: string, clock: Clock): string | null {
  const m = parseMoment(value);
  if (!m) return null;
  if (!m.hasTime) return dayText(m.wall / DAY);
  return clockText(wallAt(instant(m, clock.zone), zone));
}

const NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
export const weekdayIndex = (day: number) => (((day + 4) % 7) + 7) % 7;
export const isWeekend = (day: number) => weekdayIndex(day) % 6 === 0;

export function addBusinessDays(day: number, n: number): number {
  const step = n < 0 ? -1 : 1;
  if (Math.abs(n) > 10_000) throw new ValueError("that is too many working days");
  let left = Math.abs(Math.trunc(n));
  let d = day;
  while (left > 0) {
    d += step;
    if (!isWeekend(d)) left--;
  }
  return d;
}

/** Weekdays after `from`, up to and including `to`; negative when `to` is earlier. */
export function businessDaysBetween(from: number, to: number): number {
  if (to < from) return -businessDaysBetween(to, from) || 0;
  const span = to - from;
  let n = Math.floor(span / 7) * 5;
  for (let d = to - (span % 7) + 1; d <= to; d++) if (!isWeekend(d)) n++;
  return n;
}

export function nextWeekday(day: number, name: string): number {
  const want = NAMES.findIndex((n) => name.trim().length >= 3 && n.startsWith(name.trim().toLowerCase()));
  if (want < 0) throw new ValueError(`"${name.slice(0, 20)}" is not a weekday`);
  return day + (((want - weekdayIndex(day) + 6) % 7) + 1);
}

/** Same day of a later month; the 31st falls back to the month's last day. */
export function addMonths(day: number, months: number, clamp = true): number | null {
  const d = new Date(day * DAY);
  const first = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months + 1, 0)).getUTCDate();
  if (d.getUTCDate() > last && !clamp) return null;
  return first / DAY + Math.min(d.getUTCDate(), last) - 1;
}

export const weekStart = (day: number) => day - ((weekdayIndex(day) + 6) % 7);
export const monthEnd = (day: number) => {
  const d = new Date(day * DAY);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0) / DAY;
};

/** Half-open intervals: a meeting that ends at 10:00 does not overlap one that starts at 10:00. */
export function overlaps(a: [number, number], b: [number, number]): boolean {
  return a[0] < b[1] && b[0] < a[1];
}

export function interval(start: Json, end: Json, clock: Clock): [number, number] | null {
  const s = parseMoment(start),
    e = parseMoment(end);
  if (!s || !e) return null;
  // An all-day end date covers that whole day.
  const until = instant(e, clock.zone) + (!e.hasTime && !s.hasTime ? DAY : 0);
  return [instant(s, clock.zone), until];
}

const EVERY = /^(?:every\s+)?(?:(\d{1,3})\s+)?(day|daily|weekday|workday|week|weekly|biweekly|fortnight|month|monthly|quarter|quarterly|year|yearly|annually)s?$/i;
const MAX_OCCURRENCES = 1000;

/**
 * Each time a repeating row happens, from its start until a last day. Wall
 * time is kept across clock changes: a 09:00 stand-up stays at 09:00. Months
 * without the day (the 31st) are skipped, as calendars do.
 */
export function occurrences(start: Json, every: Json, until: Json, clock: Clock): string[] {
  const m = parseMoment(start);
  const last = dayOf(until, clock);
  if (!m) return [];
  if (last === null) throw new ValueError("a repeating row needs a last day");
  const rule = toText(every)?.trim() ?? "";
  const wall = localWall(m, clock.zone);
  const first = Math.floor(wall / DAY);
  const time = wall - first * DAY;
  const write = (day: number) => {
    if (!m.hasTime) return dayText(day);
    const at = day * DAY + time;
    return writeLike(m.offset !== undefined ? (clock.zone ? instantOf(at, clock.zone) : at - m.offset * MINUTE) : instantOf(at, clock.zone), m, clock.zone);
  };
  if (!rule || /^(none|no|once|never)$/i.test(rule)) return first <= last ? [write(first)] : [];
  const r = EVERY.exec(rule);
  if (!r) throw new ValueError(`"${rule.slice(0, 30)}" is not a repeat such as day, weekday, week, 2 weeks, month or year`);
  let n = Number(r[1] ?? 1);
  if (n < 1) throw new ValueError("a repeat must be at least 1");
  const unit = r[2].toLowerCase();
  const out: string[] = [];
  const add = (day: number) => {
    if (out.length >= MAX_OCCURRENCES) throw new ValueError(`one row repeats more than ${MAX_OCCURRENCES} times`);
    out.push(write(day));
  };
  if (/^(weekday|workday)$/.test(unit)) {
    for (let d = first; d <= last; d++) if (!isWeekend(d)) add(d);
    return out;
  }
  if (/^(day|daily|week|weekly|biweekly|fortnight)$/.test(unit)) {
    if (unit === "biweekly" || unit === "fortnight") n *= 14;
    else if (unit.startsWith("week")) n *= 7;
    for (let d = first; d <= last; d += n) add(d);
    return out;
  }
  if (unit.startsWith("quarter")) n *= 3;
  else if (!unit.startsWith("month")) n *= 12;
  for (let k = 0; ; k += n) {
    const d = addMonths(first, k, false);
    if (d !== null) {
      if (d > last) return out;
      add(d);
    } else if (addMonths(first, k)! > last) return out;
  }
}
