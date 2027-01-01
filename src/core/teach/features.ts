/**
 * What the search for a rule can look at: every column of a table, plus simple
 * readings of it (the month of a date, the part before a comma). Each feature
 * keeps the expression that FORGE's own language would use for it.
 */
import { readDate, SCALARS, wholeMonths } from "../recipe/functions";
import { clockMinutes } from "../recipe/time";
import { dayText, toDay, toNumber, toText } from "../recipe/values";
import { printName, quoteText } from "../recipe/expr";
import { isRecord, type Json, type Table } from "../table";

export type Feature = {
  expr: string;
  /** The column this is read from, when it's the column itself. */
  column?: string;
  values: Json[];
  /** Comparable form of each value: numbers by size, text by its characters. */
  keys: string[];
  cost: number;
  /** Number per row, when every filled cell is a number. */
  /** already a yes/no question, such as "in this month" */
  test?: boolean;
  /** the natural order of the groups, lowest band first */
  order?: boolean;
  nums?: (number | null)[];
  days?: (number | null)[];
};

/** Two cells are the same when they read the same to a person: 9.50 and 9.5, or " Ana" and "Ana". */
export function cellKey(v: Json | undefined): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return "#" + numKey(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "object") return JSON.stringify(v);
  const c0 = v.charCodeAt(0);
  if ((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122)) return v;
  const t = v.trim();
  if (!t) return "";
  const c = t.charCodeAt(0);
  // Most text starts with a letter; skip the number parser for it.
  if ((c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46 || c === 36 || c > 127) {
    if (/^0\d/.test(t)) return t;
    const n = safeNumber(t);
    if (n !== null) return "#" + numKey(n);
  }
  // Stray spaces count: a tidy report came from a rule that tidied.
  return v;
}
const numKey = (n: number) => String(Number(n.toPrecision(12)) || 0);

const read = new Map<string, number | null>();
export function safeNumber(v: Json): number | null {
  if (typeof v !== "string") return parsed(v);
  const known = read.get(v);
  if (known !== undefined) return known;
  if (read.size > 50000) read.clear();
  // Dates and words are turned away here: throwing an error for each one is slow.
  const n = /^\d{4}-\d\d|^\s*[A-Za-z]{2}/.test(v) ? null : parsed(v);
  read.set(v, n);
  return n;
}
function parsed(v: Json): number | null {
  try {
    return toNumber(v);
  } catch {
    return null;
  }
}
const filled = (v: Json) => v !== null && v !== "" && !(typeof v === "string" && !v.trim());

export function numbersOf(values: Json[]): (number | null)[] | undefined {
  let some = false;
  const out: (number | null)[] = new Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!filled(v)) {
      out[i] = null;
      continue;
    }
    if (typeof v !== "number" && typeof v !== "string") return undefined;
    if (typeof v === "string" && /^0\d/.test(v.trim())) return undefined; // 00123 is a code, not a number
    const n = safeNumber(v);
    if (n === null) return undefined;
    out[i] = n;
    some = true;
  }
  return some ? out : undefined;
}

const DATE = /^(?:\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$|\d{1,2}\/\d{1,2}\/\d{4}$)/;
export function daysOf(values: Json[]): (number | null)[] | undefined {
  let some = false;
  const out: (number | null)[] = new Array(values.length);
  const known = new Map<string, number | null>();
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!filled(v)) {
      out[i] = null;
      continue;
    }
    if (typeof v !== "string") return undefined;
    let day = known.get(v);
    if (day === undefined) {
      if (!DATE.test(v.trim())) return undefined;
      try {
        day = toDay(v.trim().slice(0, 10).trim());
      } catch {
        return undefined;
      }
      known.set(v, day);
    }
    out[i] = day;
    some = true;
  }
  return some ? out : undefined;
}

/** Keys, numbers and dates are worked out when first asked for: on a long file most readings never need them. */
class Reading implements Feature {
  test?: boolean;
  private k?: string[];
  private n?: (number | null)[] | null;
  private d?: (number | null)[] | null;
  constructor(public expr: string, readonly values: Json[], public cost: number, readonly column?: string) {}
  get keys() {
    return (this.k ??= this.values.map(cellKey));
  }
  get nums() {
    if (this.n === undefined) this.n = numbersOf(this.values) ?? null;
    return this.n ?? undefined;
  }
  get days() {
    if (this.d === undefined) this.d = daysOf(this.values) ?? null;
    return this.d ?? undefined;
  }
}
export function feature(expr: string, values: Json[], cost: number, column?: string): Feature {
  return new Reading(expr, values, cost, column);
}

const WEEKDAYS = ["Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday", "Wednesday"];
export const cellOf = (row: Record<string, Json>, column: string): Json => {
  if (Object.hasOwn(row, column)) return row[column];
  if (!column.includes(".")) return null;
  let v: Json = row;
  for (const part of column.split(".")) v = isRecord(v) && Object.hasOwn(v, part) ? v[part] : null;
  return v;
};

/** Columns, and fields inside JSON objects, that hold one value per row. */
export function columnFeatures(table: Table): Feature[] {
  const out: Feature[] = [];
  const add = (name: string, expr: string, depth: number) => {
    const values = table.rows.map((r) => cellOf(r, name));
    const first = values.find((v) => v !== null);
    if (isRecord(first)) {
      if (depth < 3) for (const k of new Set(values.flatMap((v) => (isRecord(v) ? Object.keys(v) : [])))) add(`${name}.${k}`, `${expr}.${/^[A-Za-z_]\w*$/.test(k) ? k : printName(k)}`, depth + 1);
      return;
    }
    if (Array.isArray(first)) {
      out.push(feature(`len(${expr})`, values.map((v) => (Array.isArray(v) ? v.length : null)), 2));
      if (first.every((x) => typeof x !== "object")) out.push(feature(`join(${expr}, ', ')`, values.map((v) => (Array.isArray(v) ? v.map((x) => toText(x) ?? "").join(", ") : "")), 2));
      return;
    }
    out.push(feature(expr, values, 1, name));
  };
  for (const c of table.columns) add(c, printName(c), 0);
  return out;
}

const titled = (s: string) => s.toLowerCase().replace(/(^|[\s\-'])(\p{L})/gu, (_, p: string, c: string) => p + c.toUpperCase());
const DELIMITERS = [" ", ",", ", ", ";", "|", "-", "_", "/", ":", ": ", "=", "@", ".", " - ", "\t"];

/** Readings of a column that reports often use. */
export function derived(base: Feature[], limit = 400): Feature[] {
  const out: Feature[] = [];
  const push = (expr: string, values: Json[], cost: number) => {
    if (out.length < limit) out.push(feature(expr, values, cost));
  };
  for (const f of base) {
    if (!f.column) continue;
    const e = f.expr;
    const at = f.nums || f.days ? undefined : clockOf(f);
    if (at) push(`num(split_part(${e}, ':', 1))`, at.map((x) => (x === null ? null : Math.floor(x / 60))), 2.2);
    if (f.days) {
      const d = f.days;
      const map = (g: (x: number) => Json) => d.map((x) => (x === null ? null : g(x)));
      push(`month_key(${e})`, map((x) => dayText(x).slice(0, 7)), 2);
      push(`year(${e})`, map((x) => Number(dayText(x).slice(0, 4))), 2);
      push(`month(${e})`, map((x) => Number(dayText(x).slice(5, 7))), 2.2);
      push(`day(${e})`, map((x) => Number(dayText(x).slice(8, 10))), 2.5);
      push(`weekday(${e})`, map((x) => WEEKDAYS[((x % 7) + 7) % 7]), 2);
      push(`is_weekend(${e})`, map((x) => ((x + 4) % 7 + 7) % 7 % 6 === 0), 2.6);
      push(`week_start(${e})`, map((x) => dayText(x - ((((x + 3) % 7) + 7) % 7))), 2.2);
      if (f.values.some((v) => typeof v === "string" && v.trim().length > 10)) {
        push(`date(${e})`, map((x) => dayText(x)), 1.5);
        push(`hour(${e})`, f.values.map((v) => (typeof v === "string" && v.length >= 13 ? Number(v.slice(11, 13)) : null)), 2.2);
        push(`time_of_day(${e})`, f.values.map((v) => (typeof v === "string" && v.length >= 16 ? v.slice(11, 16) : null)), 2.5);
      }
      continue;
    }
    if (f.nums) {
      const t = f.values.map((v) => (typeof v === "string" ? v.trim() : ""));
      // An accession number such as 1923.15 is two numbers; 12.50 in a column of prices isn't.
      if (t.every((x) => /^\d+\.\d+$/.test(x)) && new Set(t).size === t.length && new Set(t.map((x) => x.split(".")[1].length)).size > 1)
        for (const k of [1, 2]) push(`split_part(${e}, '.', ${k})`, t.map((x) => x.split(".")[k - 1]), 2.6);
      // The first figures of a whole number: 1923 is in the 192-.
      if (t.every((x) => /^(1[5-9]|20)\d\d(\.\d+)?$/.test(x))) for (const k of [1, 2, 3, 4]) push(`left(${e}, ${k})`, t.map((x) => x.slice(0, k)), 3 + k * 0.1);
      continue;
    }
    const text = f.values.map((v) => (v === null ? null : typeof v === "string" ? v : toText(v)));
    if (!text.some((t) => t)) continue;
    const map = (g: (s: string) => Json) => text.map((t) => (t === null ? null : g(t)));
    const differs = (vs: Json[]) => vs.some((v, i) => v !== text[i]);
    for (const [name, g] of [
      ["lower", (s: string) => s.toLowerCase()],
      ["upper", (s: string) => s.toUpperCase()],
      ["trim", (s: string) => s.trim()],
      ["title", (s: string) => s.toLowerCase().replace(/(^|[\s\-'])(\p{L})/gu, (_, p: string, c: string) => p + c.toUpperCase())],
    ] as const) {
      const v = map(g);
      if (differs(v)) push(`${name}(${e})`, v, 2);
    }
    if (text.some((t) => t !== null && t !== t.trim()))
      for (const [name, g] of [["lower", (s: string) => s.toLowerCase()], ["upper", (s: string) => s.toUpperCase()], ["title", (s: string) => s.toLowerCase().replace(/(^|[\s\-'])(\p{L})/gu, (_, p: string, c: string) => p + c.toUpperCase())]] as const) push(`${name}(trim(${e}))`, map((s) => g(s.trim())), 2.6);
    push(`len(${e})`, map((s) => [...s].length), 3.5);
    // Phone numbers and codes, tidied: no spaces, digits only, without the first character.
    if (text.some((t) => t !== null && /\d/.test(t))) {
      const bare = map((s) => s.replaceAll(" ", ""));
      const digits = map((s) => s.replace(/[^0-9]/g, ""));
      if (differs(bare)) push(`replace(${e}, ' ', '')`, bare, 2.6), push(`slice(replace(${e}, ' ', ''), 1)`, map((s) => s.replaceAll(" ", "").slice(1)), 3.2);
      if (differs(digits) && digits.some((d) => d)) push(`regex_replace(${e}, '[^0-9]', '')`, digits, 2.9), push(`slice(regex_replace(${e}, '[^0-9]', ''), 1)`, map((s) => s.replace(/[^0-9]/g, "").slice(1)), 3.4);
    }
    push(`slice(${e}, 1)`, map((s) => s.slice(1)), 3.6);
    for (const d of DELIMITERS) {
      const parts = text.map((t) => (t === null ? null : t.split(d)));
      const most = Math.max(...parts.map((p) => p?.length ?? 0));
      if (most < 2 || parts.filter((p) => p && p.length > 1).length < text.length * 0.5) continue;
      for (let k = 1; k <= Math.min(most, 10); k++) push(`split_part(${e}, ${quoteText(d)}, ${k})`, parts.map((p) => p?.[k - 1] ?? null), 2.5 + k * 0.1);
      push(`split_part(${e}, ${quoteText(d)}, -1)`, parts.map((p) => p?.at(-1) ?? null), 2.8);
      // "First name, properly capitalised": part of a cell, in another case.
      if (d === " " || d === "@" || d === ", ")
        for (const k of [1, 2, -1])
          for (const [name, g] of [["title", titled], ["lower", (s: string) => s.toLowerCase()], ["upper", (s: string) => s.toUpperCase()]] as const) {
            const part = parts.map((p) => (k < 0 ? p?.at(-1) : p?.[k - 1]) ?? null);
            const v = part.map((t) => (t === null ? null : g(t)));
            if (v.some((x, i) => x !== part[i])) push(`${name}(split_part(${e}, ${quoteText(d)}, ${k}))`, v, 3 + (k < 0 ? 0.2 : 0));
          }
    }
    for (const k of [1, 2, 3, 4]) {
      push(`left(${e}, ${k})`, map((s) => [...s].slice(0, k).join("")), 3 + k * 0.1);
      push(`right(${e}, ${k})`, map((s) => [...s].slice(-k).join("")), 3.2 + k * 0.1);
    }
    for (const [pattern, cost] of [["\\d+(?:\\.\\d+)?", 3.2], ["[A-Za-z]+", 3.6], ["[\\w.+-]+@[\\w.-]+", 3], ["\\d{4}-\\d{2}-\\d{2}", 3], ["\\d{1,2}:\\d{2}(?::\\d{2})?", 3], ["#(\\w+)", 3.2], ["\\(([^)]*)\\)", 3.2], ['"([^"]*)"', 3.2], ["\\[([^\\]]*)\\]", 3.2]] as const) {
      const re = new RegExp(pattern);
      const v = map((s) => {
        const m = re.exec(s);
        return m ? (m[1] ?? m[0]) : null;
      });
      if (v.filter((x) => x !== null).length >= text.length * 0.5 && differs(v)) push(`extract(${e}, ${quoteText(pattern)})`, v, cost);
    }
    // key=value and key: value pairs inside a line
    const names = new Map<string, number>();
    for (const t of text) for (const m of new Set([...(t ?? "").matchAll(/\b([A-Za-z_]\w*)(=|: )/g)].map((x) => x[1] + x[2]))) names.set(m, (names.get(m) ?? 0) + 1);
    for (const [k, n] of names) {
      if (n < text.length * 0.5) continue;
      for (const tail of ['"([^"]*)"', "([^\\s,;]+)"]) {
        const pattern = `\\b${k}${tail}`;
        const re = new RegExp(pattern);
        const v = map((s) => re.exec(s)?.[1] ?? null);
        if (v.some((x) => x !== null)) push(`extract(${e}, ${quoteText(pattern)})`, v, 3);
      }
    }
  }
  return out;
}

/** How a column writes its dates, when that isn't YYYY-MM-DD. Both orders are possible until a day passes 12. */
export function datePatterns(values: Json[]): string[] {
  const ts = values.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim());
  if (!ts.length || ts.length < values.length * 0.5) return [];
  const works = (p: string) => ts.every((t) => { try { return readDate(t, p) !== null; } catch { return false; } });
  const sep = /^\d{1,2}([/.-])\d{1,2}\1\d{2}(?:\d{2})?$/.exec(ts[0])?.[1];
  const yy = /\d{4}$/.test(ts[0]) ? "YYYY" : "YY";
  if (sep) return [`DD${sep}MM${sep}${yy}`, `MM${sep}DD${sep}${yy}`].filter(works);
  if (/^\d{1,2}(?:st|nd|rd|th)?[ -][A-Za-z]{3,9},?[ -]\d{2,4}$/.test(ts[0])) return ["D MMM YYYY"].filter(works);
  if (/^[A-Za-z]{3,9} \d{1,2},? \d{4}$/.test(ts[0])) return ["MMM D, YYYY"].filter(works);
  if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(ts[0])) return ["YYYY/MM/DD"].filter(works);
  return [];
}

/** Days from the day the report was made, for "overdue" and "next week". */
const PATTERNS = ["DD/MM/YYYY", "MM/DD/YYYY", "D/M/YYYY", "M/D/YYYY", "DD.MM.YYYY", "D.M.YYYY", "DD-MM-YYYY", "DD/MM/YY", "MM/DD/YY", "D MMM YYYY", "DD MMM YYYY", "D MMMM YYYY", "MMM D, YYYY", "MMMM D, YYYY", "MMM YYYY", "MMMM YYYY", "MMMM", "MMM", "MM/YYYY", "D MMM", "MMM D", "D MMMM", "MMMM D", "dddd D MMMM", "ddd D MMM", "ddd", "YYYY/MM/DD", "YYYYMMDD"];
/** Dates written the way this report writes them. */
export function spelledDates(base: Feature[], wanted: Set<string>): Feature[] {
  const out: Feature[] = [];
  for (const f of base) {
    if (!f.column || !f.days) continue;
    const different = new Set(f.values);
    for (const p of PATTERNS) {
      const as = new Map([...different].map((v) => [v, v === null || v === "" ? null : (SCALARS.format_date.run!([v, p], { now: "1970-01-01T00:00:00Z" }) as string)]));
      if ([...as.values()].some((v) => v !== null && wanted.has(v))) out.push(feature(`format_date(${f.expr}, '${p}')`, f.values.map((v) => as.get(v)!), 2.2));
    }
  }
  return out;
}

const yes = (f: Feature): Feature => Object.assign(f, { test: true });
export function clockFeatures(base: Feature[], now: string | undefined): Feature[] {
  if (!now) return [];
  const today = toDay(now.slice(0, 10))!;
  const dates = base.filter((f) => f.days && f.column);
  const key = { month_key: (d: number) => dayText(d).slice(0, 7), year: (d: number) => dayText(d).slice(0, 4), week_start: (d: number) => String(Math.floor((d + 3) / 7)) };
  const same = dates.slice(0, 4).flatMap((f) =>
    (Object.keys(key) as (keyof typeof key)[]).map((k) => yes(feature(`${k}(${f.expr}) == ${k}(today())`, f.days!.map((d) => d !== null && key[k](d) === key[k](today)), 2.6))),
  );
  const before = dates.slice(0, 4).map((f) => yes(feature(`month_key(${f.expr}) == month_key(add_days(today(), -day(today())))`, f.days!.map((d) => d !== null && key.month_key(d) === key.month_key(today - Number(now.slice(8, 10)))), 3)));
  const month = Number(now.slice(5, 7));
  const birthdays = dates.slice(0, 4).flatMap((f) => [
    yes(feature(`month(${f.expr}) == month(today())`, f.days!.map((d) => d !== null && Number(dayText(d).slice(5, 7)) === month), 2.8)),
    yes(feature(`right(date(${f.expr}), 5) == right(today(), 5)`, f.days!.map((d) => d !== null && dayText(d).slice(5) === now.slice(5, 10)), 3.2)),
  ]);
  const since = dates.map((f) => feature(`days_between(${f.expr}, today())`, f.days!.map((d) => (d === null ? null : today - d)), 2.35));
  const ages = dates.map((f) => feature(`floor(days_between(${f.expr}, today()) / 365.25)`, f.days!.map((d) => (d === null ? null : Math.floor((today - d) / 365.25))), 3.2));
  const months = dates.map((f) => feature(`months_between(${f.expr}, today())`, f.days!.map((d) => (d === null ? null : wholeMonths(d, today))), 3.1));
  // "Outlived its life in years": a date plus a length held in another column, already past.
  const spans = base.filter((f) => f.column && f.nums && /year|yr|month|day|week|term|life/i.test(f.column) && f.nums.every((x) => x === null || (Number.isInteger(x) && x >= 0 && x < 1200))).slice(0, 4);
  const ends = dates.slice(0, 4).flatMap((f) => spans.flatMap((s) => {
    const day = /day/i.test(s.column!), week = /week/i.test(s.column!), month = /month/i.test(s.column!);
    const e = day ? `add_days(${f.expr}, ${s.expr})` : week ? `add_days(${f.expr}, ${s.expr} * 7)` : `add_months(${f.expr}, ${month ? s.expr : `${s.expr} * 12`})`;
    const at = f.days!.map((d, i) => { const n = s.nums![i]; return d === null || n === null ? null : day ? d + n : week ? d + n * 7 : toDay(SCALARS.add_months.run!([dayText(d), month ? n : n * 12], { now }) as string); });
    return [yes(feature(`${e} < today()`, at.map((x) => x !== null && x < today), 2.4)), yes(feature(`${e} >= today()`, at.map((x) => x !== null && x >= today), 2.6))];
  }));
  return [...ends, ...since, ...ages, ...months, ...birthdays, ...dates.map((f) => feature(`days_until(${f.expr})`, f.days!.map((d) => (d === null ? null : d - today)), 2.3)), ...same, ...before];
}

/** Minutes from one column of bare times to another, past midnight when it ends earlier. */
export function clockGaps(base: Feature[]): { expr: string; minutes: (number | null)[] }[] {
  const clocks = base.filter((f) => f.column && !f.days && !f.nums).flatMap((f) => { const m = clockOf(f); return m ? [{ f, m }] : []; }).slice(0, 4);
  return clocks.flatMap((a) => clocks.filter((b) => b !== a).flatMap((b) => {
    const gap = a.m.map((x, i) => (x === null || b.m[i] === null ? null : b.m[i]! - x));
    const wrapped = { expr: `minutes_between(${a.f.expr}, ${b.f.expr})`, minutes: gap.map((x) => (x === null ? null : x + (x < 0 ? 1440 : 0))) };
    const back = gap.filter((x): x is number => x !== null && x < 0);
    // Two minutes early isn't 1,438 minutes late. A night shift is hours before, not minutes.
    const signed = { expr: `(minutes_between('00:00', ${b.f.expr}) - minutes_between('00:00', ${a.f.expr}))`, minutes: gap };
    if (/due|sched|plan|expect|book|timetabl|promis|target/i.test(`${a.f.column} ${b.f.column}`) && gap.every((x) => x === null || Math.abs(x) < 240)) return [signed];
    return back.some((x) => x <= -240) ? [wrapped] : back.length ? [signed] : gap.every((x) => x === null || x < 120) ? [wrapped, signed] : [wrapped];
  }));
}

/** A column of bare times, 09:30, in minutes after midnight. */
export const clockOf = (f: Feature): (number | null)[] | undefined => {
  const m = f.values.map(clockMinutes);
  return m.some((x) => x !== null) && m.every((x, i) => x !== null || f.keys[i] === "") ? m : undefined;
};

/** Values that look along the rows: what changed since the one before, and the total so far. */
export function alongRows(base: Feature[]): Feature[] {
  const out: Feature[] = [];
  for (const f of base) {
    if (!f.column) continue;
    const before = (vs: Json[]) => [null, ...vs.slice(0, -1)];
    out.push(feature(`previous(${f.expr})`, before(f.values), 3.2));
    if (f.days) out.push(feature(`days_between(previous(${f.expr}), ${f.expr})`, f.days.map((d, i) => (i && d !== null && f.days![i - 1] !== null ? d - f.days![i - 1]! : null)), 3.4));
    if (!f.nums) continue;
    const e = `num(${f.expr})`;
    const v = f.nums;
    const diff = v.map((x, i) => (i && x !== null && v[i - 1] !== null ? x - v[i - 1]! : null));
    out.push(feature(`${e} - previous(${e})`, diff, 3.3));
    out.push(feature(`coalesce(${e} - previous(${e}), 0)`, diff.map((x) => x ?? 0), 3.9));
    out.push(feature(`round((${e} - previous(${e})) / previous(${e}) * 100, 1)`, diff.map((x, i) => (x === null || !v[i - 1] ? null : Math.round((x / v[i - 1]!) * 1000) / 10)), 4.2));
    let total = 0;
    out.push(feature(`running_total(${e})`, v.map((x) => (total += x ?? 0)), 3.2));
  }
  return out;
}

/** Values worked out from two columns, which a condition may depend on: how late, how much in all. */
export function pairFeatures(base: Feature[]): Feature[] {
  const out: Feature[] = [];
  const nums = base.filter((f) => f.nums && f.column).slice(0, 7);
  const days = base.filter((f) => f.days && f.column).slice(0, 5);
  const zip = (a: (number | null)[], b: (number | null)[], g: (x: number, y: number) => number) => a.map((x, i) => (x === null || b[i] === null ? null : g(x, b[i]!)));
  const stamp = (f: Feature) => f.values.map((v) => (typeof v === "string" && v.trim().length > 10 ? Date.parse(v.trim().replace(" ", "T").replace(/(:\d{2}(?:\.\d+)?)$/, "$1Z")) / 60000 : null));
  for (const a of days)
    for (const b of days) {
      if (a === b) continue;
      const [x, y] = [stamp(a), stamp(b)];
      if (x.every((v) => v !== null && !Number.isNaN(v)) && y.every((v) => v !== null && !Number.isNaN(v))) out.push(feature(`minutes_between(${a.expr}, ${b.expr})`, zip(x, y, (p, q) => q - p), 2.4));
      else out.push(feature(`days_between(${a.expr}, ${b.expr})`, zip(a.days!, b.days!, (p, q) => q - p), 2.4));
    }
  for (const g of clockGaps(base)) out.push(feature(g.expr, g.minutes, 2.5), feature(g.expr.replaceAll("minutes_between", "hours_between"), g.minutes.map((x) => (x === null ? null : x / 60)), 2.5));
  for (let a = 0; a < nums.length; a++)
    for (let b = 0; b < nums.length; b++) {
      if (a === b) continue;
      if (a < b) out.push(feature(`${nums[a].expr} * ${nums[b].expr}`, zip(nums[a].nums!, nums[b].nums!, (p, q) => p * q), 3));
      out.push(feature(`${nums[a].expr} - ${nums[b].expr}`, zip(nums[a].nums!, nums[b].nums!, (p, q) => p - q), 3));
    }
  return out;
}
