/**
 * Every function a recipe expression may call. One table holds arity, result
 * type, behavior and the plain-English phrasing, so the evaluator and the
 * English renderer cannot drift apart.
 */
import type { Json } from "../table";
import { safeRegex } from "./regex";
import {
  asList,
  compare,
  dayText,
  equal,
  numberText,
  sortCompare,
  toBool,
  toNumber,
  toText,
  ValueError,
} from "./values";
import { keyOf } from "../table";
import {
  addBusinessDays,
  addMinutes,
  addMonths,
  businessDaysBetween,
  dayOf,
  interval,
  inZone,
  isWeekend,
  minutesBetween,
  monthEnd,
  nextWeekday,
  nowText,
  overlaps,
  timeOfDay,
  today,
  weekStart,
} from "./time";

export type ValueType = "number" | "text" | "bool" | "list" | "object" | "any";
/** row: the place of the row being worked out, from 1; set only inside a derive step. */
export type EvalContext = { now: string; zone?: string; row?: number };

export type ScalarFn = {
  kind: "scalar";
  min: number;
  max: number;
  type: ValueType | ((args: ValueType[]) => ValueType);
  english: (a: string[]) => string;
  /** Lazy functions receive thunks so unused branches never run. */
  lazy?: (args: (() => Json)[], ctx: EvalContext) => Json;
  run?: (args: Json[], ctx: EvalContext) => Json;
  /** Text arguments that must be literal patterns (checked at build time). */
  patternArg?: number;
  /** Reads other rows of the table, so it works only inside a derive step. */
  alongRows?: boolean;
};
export type AggregateFn = {
  kind: "aggregate";
  min: number;
  max: number;
  type: ValueType | ((args: ValueType[]) => ValueType);
  english: (a: string[]) => string;
  reduce: (values: Json[]) => Json;
};
export type Fn = ScalarFn | AggregateFn;

const num = (v: Json) => toNumber(v);
const txt = (v: Json) => toText(v);
const nullish = (...vs: Json[]) => vs.some((v) => v === null);
const finite = (n: number) => {
  if (!Number.isFinite(n)) throw new ValueError("the arithmetic result is not a finite number");
  return n;
};

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function roundTo(x: number, digits: number): number {
  if (!Number.isInteger(digits) || digits < -6 || digits > 10)
    throw new ValueError("round() takes between -6 and 10 digits");
  const f = Math.pow(10, digits);
  // Round half away from zero on the decimal representation, not binary noise.
  const scaled = Number((Math.abs(x) * f).toPrecision(15));
  return (Math.sign(x) * Math.round(scaled)) / f;
}

/** A date written day first, month first or with the month's name, as YYYY-MM-DD. */
export function readDate(v: string | null, pattern: string): string | null {
  const t = v?.trim();
  if (!t) return null;
  const order = [...pattern.matchAll(/D+|M+|Y+/g)].map((m) => m[0][0]);
  if ([...order].sort().join("") !== "DMY") throw new ValueError("parse_date() needs a pattern such as DD/MM/YYYY");
  const parts = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const at = (k: string) => parts[order.indexOf(k)] ?? "";
  const named = MONTH_NAMES.findIndex((m) => at("M").length > 2 && m.toLowerCase().startsWith(at("M").toLowerCase().slice(0, 3))) + 1;
  const [y, m, d] = [Number(at("Y")), named || Number(at("M")), Number(at("D").replace(/(st|nd|rd|th)$/i, ""))];
  const year = at("Y").length === 2 ? 2000 + y : y;
  const day = new Date(Date.UTC(year, m - 1, d));
  if (parts.length < 3 || Number.isNaN(day.getTime()) || day.getUTCDate() !== d || day.getUTCMonth() !== m - 1) throw new ValueError(`"${t.slice(0, 40)}" is not a date written as ${pattern}`);
  return day.toISOString().slice(0, 10);
}

/** Totals down the page, kept free of binary noise: 0.1 + 0.2 - 0.3 is 0. */
export function runningTotals(values: Json[]): number[] {
  const ns = values.map((v) => toNumber(v) ?? 0);
  const places = Math.min(10, Math.max(0, ...ns.map((n) => /\.(\d+)$/.exec(String(n))?.[1].length ?? 0)));
  let total = 0;
  return ns.map((n) => (total = roundTo(total + n, places)));
}

const WEEKDAYS = ["Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday", "Wednesday"];

function text1(english: (a: string) => string, f: (s: string) => Json): ScalarFn {
  return {
    kind: "scalar",
    min: 1,
    max: 1,
    type: "text",
    english: ([a]) => english(a),
    run: ([v]) => {
      const s = txt(v);
      return s === null ? null : f(s);
    },
  };
}
function num1(english: (a: string) => string, f: (n: number) => number): ScalarFn {
  return {
    kind: "scalar",
    min: 1,
    max: 1,
    type: "number",
    english: ([a]) => english(a),
    run: ([v]) => {
      const n = num(v);
      return n === null ? null : finite(f(n));
    },
  };
}

/** A function of one calendar day, on the recipe's calendar. */
function dayFn(type: ValueType, english: (a: string) => string, f: (day: number, ctx: EvalContext) => Json): ScalarFn {
  return {
    kind: "scalar",
    min: 1,
    max: 1,
    type,
    english: ([a]) => english(a),
    run: ([v], ctx) => {
      const d = dayOf(v, ctx);
      return d === null ? null : f(d, ctx);
    },
  };
}
/** A date moved by a whole number of units. */
function shiftFn(english: (a: string[]) => string, f: (day: number, n: number) => number): ScalarFn {
  return {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "text",
    english,
    run: ([a, n], ctx) => {
      const d = dayOf(a, ctx),
        k = num(n);
      return d === null || k === null ? null : dayText(f(d, Math.trunc(k)));
    },
  };
}

/** Full months from one day to another; the last one counts once its day of the month is reached. */
export function wholeMonths(from: number, to: number): number {
  if (to < from) return -wholeMonths(to, from);
  const [a, b] = [dayText(from), dayText(to)].map((t) => t.split("-").map(Number));
  return (b[0] - a[0]) * 12 + b[1] - a[1] - (b[2] < a[2] ? 1 : 0);
}
export const SCALARS: Record<string, ScalarFn> = {
  num: { kind: "scalar", min: 1, max: 1, type: "number", english: ([a]) => `${a} as a number`, run: ([v]) => num(v) },
  text: { kind: "scalar", min: 1, max: 1, type: "text", english: ([a]) => `${a} as text`, run: ([v]) => txt(v) },
  bool: { kind: "scalar", min: 1, max: 1, type: "bool", english: ([a]) => `${a} as true/false`, run: ([v]) => toBool(v) },
  lower: text1((a) => `${a} in lowercase`, (s) => s.toLowerCase()),
  upper: text1((a) => `${a} in uppercase`, (s) => s.toUpperCase()),
  trim: text1((a) => `${a} without surrounding spaces`, (s) => s.trim()),
  title: text1(
    (a) => `${a} in Title Case`,
    (s) => s.toLowerCase().replace(/(^|[\s\-'])(\p{L})/gu, (_, p: string, c: string) => p + c.toUpperCase()),
  ),
  len: {
    kind: "scalar",
    min: 1,
    max: 1,
    type: "number",
    english: ([a]) => `the length of ${a}`,
    run: ([v]) => (v === null ? null : Array.isArray(v) ? v.length : [...(txt(v) as string)].length),
  },
  contains: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "bool",
    english: ([a, b]) => `${a} contains ${b}`,
    run: ([a, b]) => {
      if (Array.isArray(a)) return a.some((x) => equal(x, b));
      if (nullish(a, b)) return false;
      return (txt(a) as string).includes(txt(b) as string);
    },
  },
  icontains: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "bool",
    english: ([a, b]) => `${a} contains ${b} (ignoring case)`,
    run: ([a, b]) => (nullish(a, b) ? false : (txt(a) as string).toLowerCase().includes((txt(b) as string).toLowerCase())),
  },
  starts_with: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "bool",
    english: ([a, b]) => `${a} starts with ${b}`,
    run: ([a, b]) => (nullish(a, b) ? false : (txt(a) as string).startsWith(txt(b) as string)),
  },
  ends_with: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "bool",
    english: ([a, b]) => `${a} ends with ${b}`,
    run: ([a, b]) => (nullish(a, b) ? false : (txt(a) as string).endsWith(txt(b) as string)),
  },
  replace: {
    kind: "scalar",
    min: 3,
    max: 3,
    type: "text",
    english: ([a, b, c]) => `${a} with every ${b} replaced by ${c}`,
    run: ([a, b, c]) => {
      if (a === null) return null;
      const from = txt(b) ?? "";
      if (!from) return txt(a);
      return (txt(a) as string).split(from).join(txt(c) ?? "");
    },
  },
  regex_replace: {
    kind: "scalar",
    min: 3,
    max: 3,
    type: "text",
    patternArg: 1,
    english: ([a, b, c]) => `${a} with text matching ${b} replaced by ${c}`,
    run: ([a, b, c]) => (a === null ? null : safeRegex(txt(b) ?? "").replaceAll(txt(a) as string, txt(c) ?? "")),
  },
  left: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "text",
    english: ([a, n]) => `the first ${n} characters of ${a}`,
    run: ([a, n]) => (a === null ? null : [...(txt(a) as string)].slice(0, Math.max(0, num(n) ?? 0)).join("")),
  },
  right: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "text",
    english: ([a, n]) => `the last ${n} characters of ${a}`,
    run: ([a, n]) => {
      if (a === null) return null;
      const chars = [...(txt(a) as string)];
      const k = Math.max(0, num(n) ?? 0);
      return k === 0 ? "" : chars.slice(-k).join("");
    },
  },
  slice: {
    kind: "scalar",
    min: 2,
    max: 3,
    type: (t) => (t[0] === "list" ? "list" : "text"),
    english: ([a, b, c]) => (c ? `${a} from position ${b} up to ${c}` : `${a} from position ${b}`),
    run: ([a, b, c]) => {
      if (a === null) return null;
      const start = num(b) ?? 0;
      const end = c === undefined || c === null ? undefined : (num(c) ?? undefined);
      if (Array.isArray(a)) return a.slice(start, end);
      return [...(txt(a) as string)].slice(start, end).join("");
    },
  },
  split: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "list",
    english: ([a, b]) => `${a} split at each ${b}`,
    run: ([a, b]) => (a === null ? [] : (txt(a) as string).split(txt(b) ?? ",")),
  },
  split_part: {
    kind: "scalar",
    min: 3,
    max: 3,
    type: "text",
    english: ([a, b, n]) => `piece ${n} of ${a} split at ${b}`,
    run: ([a, b, n]) => {
      if (a === null) return null;
      const parts = (txt(a) as string).split(txt(b) ?? ",");
      const k = num(n) ?? 1;
      const index = k < 0 ? parts.length + k : k - 1;
      return parts[index] ?? null;
    },
  },
  join: {
    kind: "scalar",
    min: 1,
    max: 2,
    type: "text",
    english: ([a, b]) => `${a} joined with ${b ?? "', '"}`,
    run: ([a, b]) => asList(a).map((x) => txt(x) ?? "").join(b === undefined ? ", " : (txt(b) ?? "")),
  },
  concat: {
    kind: "scalar",
    min: 1,
    max: 16,
    type: "text",
    english: (a) => a.join(" followed by "),
    run: (args) => args.map((v) => txt(v) ?? "").join(""),
  },
  coalesce: {
    kind: "scalar",
    min: 1,
    max: 16,
    type: (t) => t.find((x) => x !== "any") ?? "any",
    english: (a) => a.join(", or else "),
    lazy: (args) => {
      for (const arg of args) {
        const v = arg();
        if (v !== null && v !== "") return v;
      }
      return null;
    },
  },
  if: {
    kind: "scalar",
    min: 2,
    max: 3,
    type: (t) => (t[1] === t[2] || t[2] === undefined ? t[1] : t[1] === "any" ? t[2] : t[2] === "any" ? t[1] : "any"),
    english: ([c, a, b]) => (b === undefined ? `${a} when ${c}` : `${a} when ${c}, otherwise ${b}`),
    lazy: ([c, a, b]) => {
      const cond = c();
      const truth = cond === null ? false : typeof cond === "boolean" ? cond : toBool(cond);
      return truth ? a() : b ? b() : null;
    },
  },
  is_null: {
    kind: "scalar",
    min: 1,
    max: 1,
    type: "bool",
    english: ([a]) => `${a} is missing`,
    run: ([v]) => v === null,
  },
  is_empty: {
    kind: "scalar",
    min: 1,
    max: 1,
    type: "bool",
    english: ([a]) => `${a} is empty`,
    run: ([v]) => v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0),
  },
  is_number: {
    kind: "scalar",
    min: 1,
    max: 1,
    type: "bool",
    english: ([a]) => `${a} is a number`,
    run: ([v]) => {
      try {
        return num(v) !== null;
      } catch {
        return false;
      }
    },
  },
  round: {
    kind: "scalar",
    min: 1,
    max: 2,
    type: "number",
    english: ([a, d]) => (d && d !== "0" ? `${a} rounded to ${d} decimal places` : `${a} rounded to a whole number`),
    run: ([v, d]) => {
      const n = num(v);
      return n === null ? null : roundTo(n, d === undefined ? 0 : (num(d) ?? 0));
    },
  },
  fixed: {
    kind: "scalar",
    min: 2,
    max: 3,
    type: "text",
    english: ([a, d, t]) => `${a} written with ${d} decimal places${t ? " and commas between thousands" : ""}`,
    run: ([v, d, t]) => {
      const n = num(v);
      if (n === null) return null;
      const places = num(d) ?? 0;
      if (!Number.isInteger(places) || places < 0 || places > 10) throw new ValueError("decimal places must be a whole number from 0 to 10");
      const [whole, rest] = roundTo(n, places).toFixed(places).split(".");
      const shown = txt(t ?? null) ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, txt(t)!) : whole;
      return rest === undefined ? shown : `${shown}.${rest}`;
    },
  },
  floor: num1((a) => `${a} rounded down`, Math.floor),
  ceil: num1((a) => `${a} rounded up`, Math.ceil),
  abs: num1((a) => `the absolute value of ${a}`, Math.abs),
  sqrt: num1((a) => `the square root of ${a}`, (n) => {
    if (n < 0) throw new ValueError("square root of a negative number");
    return Math.sqrt(n);
  }),
  least: {
    kind: "scalar",
    min: 1,
    max: 16,
    type: "number",
    english: (a) => `the smallest of ${a.join(", ")}`,
    run: (args) => {
      const ns = args.map(num).filter((n): n is number => n !== null);
      return ns.length ? Math.min(...ns) : null;
    },
  },
  greatest: {
    kind: "scalar",
    min: 1,
    max: 16,
    type: "number",
    english: (a) => `the largest of ${a.join(", ")}`,
    run: (args) => {
      const ns = args.map(num).filter((n): n is number => n !== null);
      return ns.length ? Math.max(...ns) : null;
    },
  },
  date: dayFn("text", (a) => `${a} as a date`, dayText),
  year: dayFn("number", (a) => `the year of ${a}`, (d) => part(d, 0)),
  month: dayFn("number", (a) => `the month of ${a}`, (d) => part(d, 1)),
  day: dayFn("number", (a) => `the day of the month of ${a}`, (d) => part(d, 2)),
  month_key: dayFn("text", (a) => `the year and month of ${a}`, (d) => dayText(d).slice(0, 7)),
  parse_date: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "text",
    english: ([a, p]) => `${a} read as ${p}`,
    run: ([v, p]) => readDate(txt(v), txt(p) ?? ""),
  },
  format_date: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "text",
    english: ([a, p]) => `${a} written as ${p}`,
    run: ([v, p], ctx) => {
      const d = dayOf(v, ctx);
      if (d === null) return null;
      const [y, m, n] = [part(d, 0), part(d, 1), part(d, 2)];
      const week = WEEKDAYS[((d % 7) + 7) % 7];
      const two = (x: number) => String(x).padStart(2, "0");
      const parts: Record<string, string> = { YYYY: String(y), YY: two(y % 100), MMMM: MONTH_NAMES[m - 1], MMM: MONTH_NAMES[m - 1].slice(0, 3), MM: two(m), M: String(m), DD: two(n), D: String(n), dddd: week, ddd: week.slice(0, 3) };
      return (txt(p) ?? "").replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd/g, (k) => parts[k]);
    },
  },
  weekday: dayFn("text", (a) => `the weekday of ${a}`, (d) => WEEKDAYS[((d % 7) + 7) % 7]),
  is_weekend: dayFn("bool", (a) => `${a} falls on a weekend`, isWeekend),
  week_start: dayFn("text", (a) => `the Monday of the week of ${a}`, (d) => dayText(weekStart(d))),
  month_end: dayFn("text", (a) => `the last day of the month of ${a}`, (d) => dayText(monthEnd(d))),
  is_date: {
    kind: "scalar",
    min: 1,
    max: 1,
    type: "bool",
    english: ([a]) => `${a} is a real date`,
    run: ([v], ctx) => {
      try {
        return dayOf(v, ctx) !== null;
      } catch {
        return false;
      }
    },
  },
  days_between: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "number",
    english: ([a, b]) => `the number of days from ${a} to ${b}`,
    run: ([a, b], ctx) => {
      const x = dayOf(a, ctx),
        y = dayOf(b, ctx);
      return x === null || y === null ? null : y - x;
    },
  },
  months_between: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "number",
    english: ([a, b]) => `the number of whole months from ${a} to ${b}`,
    run: ([a, b], ctx) => {
      const x = dayOf(a, ctx),
        y = dayOf(b, ctx);
      return x === null || y === null ? null : wholeMonths(x, y);
    },
  },
  days_until: dayFn("number", (a) => `the number of days from today to ${a}`, (d, ctx) => d - today(ctx)),
  business_days_between: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "number",
    english: ([a, b]) => `the number of weekdays after ${a}, up to ${b}`,
    run: ([a, b], ctx) => {
      const x = dayOf(a, ctx),
        y = dayOf(b, ctx);
      return x === null || y === null ? null : businessDaysBetween(x, y);
    },
  },
  add_days: shiftFn(([a, n]) => `${a} plus ${n} days`, (d, n) => d + n),
  add_business_days: shiftFn(([a, n]) => `${a} plus ${n} weekdays`, addBusinessDays),
  add_months: shiftFn(([a, n]) => `${a} plus ${n} months`, (d, n) => addMonths(d, n)!),
  next_weekday: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "text",
    english: ([a, b]) => `the first ${b} after ${a}`,
    run: ([a, b], ctx) => {
      const d = dayOf(a, ctx),
        name = txt(b);
      return d === null || name === null ? null : dayText(nextWeekday(d, name));
    },
  },
  time_of_day: { kind: "scalar", min: 1, max: 1, type: "text", english: ([a]) => `the time of day of ${a}`, run: ([v], ctx) => timeOfDay(v, ctx) },
  hour: {
    kind: "scalar",
    min: 1,
    max: 1,
    type: "number",
    english: ([a]) => `the hour of ${a}`,
    run: ([v], ctx) => {
      const t = timeOfDay(v, ctx);
      return t === null ? null : Number(t.slice(0, 2));
    },
  },
  minutes_between: { kind: "scalar", min: 2, max: 2, type: "number", english: ([a, b]) => `the minutes from ${a} to ${b}`, run: ([a, b], ctx) => minutesBetween(a, b, ctx) },
  hours_between: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "number",
    english: ([a, b]) => `the hours from ${a} to ${b}`,
    run: ([a, b], ctx) => {
      const n = minutesBetween(a, b, ctx);
      return n === null ? null : n / 60;
    },
  },
  minutes_until: { kind: "scalar", min: 1, max: 1, type: "number", english: ([a]) => `the minutes from now to ${a}`, run: ([a], ctx) => minutesBetween(ctx.now, a, ctx) },
  add_minutes: { kind: "scalar", min: 2, max: 2, type: "text", english: ([a, n]) => `${a} plus ${n} minutes`, run: ([a, n], ctx) => addMinutes(a, num(n), ctx) },
  in_zone: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "text",
    english: ([a, z]) => `${a} on the clock of ${z}`,
    run: ([a, z], ctx) => {
      const zone = txt(z);
      return zone === null ? null : inZone(a, zone, ctx);
    },
  },
  overlaps: {
    kind: "scalar",
    min: 4,
    max: 4,
    type: "bool",
    english: ([a, b, c, d]) => `${a} to ${b} overlaps ${c} to ${d}`,
    run: ([a, b, c, d], ctx) => {
      const x = interval(a, b, ctx),
        y = interval(c, d, ctx);
      return !!x && !!y && overlaps(x, y);
    },
  },
  row_number: { kind: "scalar", min: 0, max: 0, type: "number", english: () => "the row's place in the current order, from 1", run: (_, ctx) => ctx.row ?? null },
  previous: { kind: "scalar", min: 1, max: 1, type: (t) => t[0] ?? "any", alongRows: true, english: ([a]) => `${a} on the row before`, run: () => null },
  running_total: { kind: "scalar", min: 1, max: 1, type: "number", alongRows: true, english: ([a]) => `the running total of ${a}`, run: () => null },
  today: { kind: "scalar", min: 0, max: 0, type: "text", english: () => "today's date", run: (_, ctx) => dayText(today(ctx)) },
  now: { kind: "scalar", min: 0, max: 0, type: "text", english: () => "the current time", run: (_, ctx) => nowText(ctx) },
  matches: {
    kind: "scalar",
    min: 2,
    max: 2,
    type: "bool",
    patternArg: 1,
    english: ([a, b]) => `${a} matches the pattern ${b}`,
    run: ([a, b]) => (a === null ? false : safeRegex(txt(b) ?? "").test(txt(a) as string)),
  },
  extract: {
    kind: "scalar",
    min: 2,
    max: 3,
    type: "text",
    patternArg: 1,
    english: ([a, b]) => `the part of ${a} matching ${b}`,
    run: ([a, b, g]) => {
      if (a === null) return null;
      const re = safeRegex(txt(b) ?? "");
      const m = re.exec(txt(a) as string);
      if (!m) return null;
      const group = g === undefined ? (re.groupCount >= 1 ? 1 : 0) : (num(g) ?? 0);
      return m.groups[group] ?? null;
    },
  },
};

const part = (day: number, index: number) => Number(dayText(day).split("-")[index]);

export const ALIASES: Record<string, string> = {
  number: "num",
  to_number: "num",
  float: "num",
  int: "num",
  str: "text",
  string: "text",
  to_text: "text",
  boolean: "bool",
  lowercase: "lower",
  uppercase: "upper",
  strip: "trim",
  length: "len",
  startswith: "starts_with",
  endswith: "ends_with",
  includes: "contains",
  substring: "slice",
  substr: "slice",
  iif: "if",
  if_else: "if",
  ifelse: "if",
  isnull: "is_null",
  is_blank: "is_empty",
  isempty: "is_empty",
  ceiling: "ceil",
  regexp_replace: "regex_replace",
  regex_match: "matches",
  regexp_extract: "extract",
  regex_extract: "extract",
  lag: "previous",
  cumulative_sum: "running_total",
  cumsum: "running_total",
  running_sum: "running_total",
  rownumber: "row_number",
  row_num: "row_number",
  datediff: "days_between",
  difference_in_days: "days_between",
  difference_in_hours: "hours_between",
  difference_in_minutes: "minutes_between",
  date_of_day: "date",
  as_date: "date",
  to_date: "date",
  date_add: "add_days",
  adddays: "add_days",
  date_diff: "days_between",
  current_date: "today",
  current_time: "now",
  current_timestamp: "now",
  minutes_diff: "minutes_between",
  duration_minutes: "minutes_between",
  duration_hours: "hours_between",
  add_weekdays: "add_business_days",
  weekdays_between: "business_days_between",
  convert_timezone: "in_zone",
  to_timezone: "in_zone",
  min_of: "least",
  max_of: "greatest",
  avg: "mean",
  average: "mean",
  n_distinct: "count_distinct",
  nunique: "count_distinct",
  collect: "list",
  concat_ws: "concat",
};

const numbers = (values: Json[]) => {
  const out: number[] = [];
  for (const v of values) {
    const n = toNumber(v);
    if (n !== null) out.push(n);
  }
  return out;
};

export const AGGREGATES: Record<string, AggregateFn> = {
  count: {
    kind: "aggregate",
    min: 0,
    max: 1,
    type: "number",
    english: ([a]) => (a ? `the number of rows with ${a}` : "the number of rows"),
    reduce: (values) => values.length,
  },
  count_distinct: {
    kind: "aggregate",
    min: 1,
    max: 1,
    type: "number",
    english: ([a]) => `the number of different ${a}`,
    reduce: (values) => new Set(values.filter((v) => v !== null).map(keyOf)).size,
  },
  sum: {
    kind: "aggregate",
    min: 1,
    max: 1,
    type: "number",
    english: ([a]) => `the total of ${a}`,
    reduce: (values) => numbers(values).reduce((s, n) => finite(s + n), 0),
  },
  mean: {
    kind: "aggregate",
    min: 1,
    max: 1,
    type: "number",
    english: ([a]) => `the average of ${a}`,
    reduce: (values) => {
      const ns = numbers(values);
      return ns.length ? finite(ns.reduce((s, n) => s + n, 0) / ns.length) : null;
    },
  },
  median: {
    kind: "aggregate",
    min: 1,
    max: 1,
    type: "number",
    english: ([a]) => `the median of ${a}`,
    reduce: (values) => {
      const ns = numbers(values).sort((x, y) => x - y);
      if (!ns.length) return null;
      const mid = Math.floor(ns.length / 2);
      return ns.length % 2 ? ns[mid] : (ns[mid - 1] + ns[mid]) / 2;
    },
  },
  min: {
    kind: "aggregate",
    min: 1,
    max: 1,
    type: (t) => t[0],
    english: ([a]) => `the smallest ${a}`,
    reduce: (values) => extreme(values, -1),
  },
  max: {
    kind: "aggregate",
    min: 1,
    max: 1,
    type: (t) => t[0],
    english: ([a]) => `the largest ${a}`,
    reduce: (values) => extreme(values, 1),
  },
  first: {
    kind: "aggregate",
    min: 1,
    max: 1,
    type: (t) => t[0],
    english: ([a]) => `the first ${a}`,
    reduce: (values) => values[0] ?? null,
  },
  last: {
    kind: "aggregate",
    min: 1,
    max: 1,
    type: (t) => t[0],
    english: ([a]) => `the last ${a}`,
    reduce: (values) => values.at(-1) ?? null,
  },
  list: {
    kind: "aggregate",
    min: 1,
    max: 1,
    type: "list",
    english: ([a]) => `the list of ${a}`,
    reduce: (values) => values,
  },
};

/** min/max over a group: numeric when every value reads as a number. */
function extreme(values: Json[], direction: 1 | -1): Json {
  const present = values.filter((v) => v !== null && v !== "");
  if (!present.length) return null;
  let allNumeric = true;
  for (const v of present) {
    if (typeof v === "number") continue;
    try {
      if (toNumber(v) === null) allNumeric = false;
    } catch {
      allNumeric = false;
    }
  }
  let best = present[0];
  for (const v of present.slice(1)) {
    const c = allNumeric ? (toNumber(v)! - toNumber(best)!) : (compare(v, best) ?? sortCompare(v, best));
    if (c * direction > 0) best = v;
  }
  return best;
}

export function resolveName(name: string): string {
  return ALIASES[name] ?? name;
}

/** In a summarize, a one-argument min/max is the aggregate. */
export function lookup(
  name: string,
  args: number,
  inSummary: boolean,
): { fn: Fn; name: string } | undefined {
  const n = resolveName(name);
  if (inSummary && AGGREGATES[n]) return { fn: AGGREGATES[n], name: n };
  // min(a, b) compares values; min(x) is the smallest x across rows.
  if ((n === "min" || n === "max") && args !== 1)
    return { fn: SCALARS[n === "min" ? "least" : "greatest"], name: n === "min" ? "least" : "greatest" };
  if (SCALARS[n]) return { fn: SCALARS[n], name: n };
  if (AGGREGATES[n]) return { fn: AGGREGATES[n], name: n };
  void args;
  return undefined;
}

export const ALL_FUNCTION_NAMES = [...Object.keys(SCALARS), ...Object.keys(AGGREGATES), "min", "max"];

export { numberText };
