/**
 * Host repairs that need the request's own words: which way a time difference
 * runs, what "latest" keeps, which columns a file was asked to hold. Each rule
 * is about English and applies only when the wording has a single reading; an
 * unclear one is left to the checks and to the person.
 */
import { printName, quoteText, walkExpr, type Expr } from "../recipe/expr";
import { AGGREGATES, resolveName } from "../recipe/functions";
import type { Recipe, Step } from "../recipe/schema";
import type { Table } from "../table";
import { namedColumns, templateKeys } from "../verify/properties";
import { withoutQuoted, type TypedIntent } from "./intent";
import { columnsBefore, escapeRe, mapExprs, tryParse, type Repaired } from "./repair";

type Call = Extract<Expr, { k: "call" }>;
type Edit = { s: number; e: number; text: string };

const PAST = /\b(ago|overdue|past (?:its|their|the|due)|(?:has|have) passed|gone past|older than|expired|days late)\b/i;
const FUTURE = /\b(from now|within|in the next|(?:the|over the) (?:next|coming)|upcoming|away)\b/i;
const COUNTS_DOWN = /\b(until|left|remaining|to go)\b|_(?:left|remaining|until)\b/i;
const COUNTS_UP = /\b(ago|since|overdue|late|old|age)\b|_(?:ago|since|overdue|late|old)\b/i;
const BETWEEN = new Set(["days_between", "minutes_between", "hours_between", "business_days_between"]);

const fnOf = (e: Expr) => (e.k === "call" ? resolveName(e.fn) : "");
const isNow = (e: Expr) => e.k === "call" && !e.args.length && (fnOf(e) === "today" || fnOf(e) === "now");
const columnOf = (e: Expr | undefined) => (e?.k === "col" ? e.path.join(".") : undefined);
/** The column inside date(due) or due. */
const dateColumn = (e: Expr): string | undefined => columnOf(e) ?? (e.k === "call" && e.args.length === 1 && fnOf(e) === "date" ? columnOf(e.args[0]) : undefined);
const numberOf = (e: Expr) => (e.k === "lit" && typeof e.v === "number" ? e.v : undefined);
const edit = (source: string, edits: Edit[]) => edits.sort((a, b) => b.s - a.s).reduce((t, x) => t.slice(0, x.s) + x.text + t.slice(x.e), source);
const usesAggregate = (e: Expr) => {
  let yes = false;
  walkExpr(e, (x) => { if (x.k === "call" && resolveName(x.fn) in AGGREGATES) yes = true; });
  return yes;
};
const hasColumn = (e: Expr) => {
  let yes = false;
  walkExpr(e, (x) => { if (x.k === "col") yes = true; });
  return yes;
};
const swapped = (source: string, c: Call): Edit => {
  const [a, b] = c.args;
  return { s: c.s, e: c.e, text: `${c.fn}(${source.slice(b.s, b.e)}, ${source.slice(a.s, a.e)})` };
};

/** 2027-05-18 without quotes would be a subtraction. */
function quoteDates(source: string): string {
  const parts = source.split(/('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`[^`]*`)/);
  return parts.map((p, i) => (i % 2 ? p : p.replace(/(?<![\w.-])\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?(?![\w-])/g, "'$&'"))).join("");
}

/** "past their due date" and "within the next 7 days" each fix which side of today a date must be on. */
function filterDirection(source: string, request: string, side: (column: string) => "past" | "future" | undefined): string {
  const root = tryParse(source);
  const past = PAST.test(request.replace(/\b(?:not|n't|never)\s+(?:yet\s+)?(?:expired|passed|overdue)\b/gi, "")), future = FUTURE.test(request);
  if (!root) return source;
  const edits: Edit[] = [];
  // How many comparisons look at a column: a second one is already the other bound.
  const reads = new Map<string, number>();
  walkExpr(root, (e) => {
    if (e.k !== "bin" || !["<", "<=", ">", ">=", "=="].includes(e.op)) return;
    const seen = new Set<string>();
    for (const x of [e.l, e.r]) walkExpr(x, (y) => { const c = columnOf(y); if (c) seen.add(c); });
    for (const c of seen) reads.set(c, (reads.get(c) ?? 0) + 1);
  });
  walkExpr(root, (e) => {
    if (e.k !== "bin" || !["<", "<=", ">", ">="].includes(e.op) || e.l.k !== "call") return;
    const n = numberOf(e.r);
    if (n === undefined || n < 0 || !BETWEEN.has(fnOf(e.l)) || e.l.args.length !== 2) return;
    const [a, b] = e.l.args;
    const col = dateColumn(a) ?? dateColumn(b);
    if (!col) return;
    const ahead = isNow(a) && !!dateColumn(b), behind = isNow(b) && !!dateColumn(a);
    const atLeast = e.op.startsWith(">");
    // "at least 30 days from now" can never hold for a column of past dates: it was meant as 30 days ago.
    if (atLeast && n > 0 && ((ahead && side(col) === "past") || (behind && side(col) === "future"))) {
      edits.push(swapped(source, e.l));
      return;
    }
    if (past === future) return;
    if (past && ahead && atLeast) edits.push(swapped(source, e.l));
    if (future && (ahead || behind) && !atLeast && reads.get(col) === 1) {
      const call = ahead ? source.slice(e.l.s, e.l.e) : swapped(source, e.l).text;
      edits.push({ s: e.s, e: e.e, text: `(${call} >= 0 and ${call} ${e.op} ${source.slice(e.r.s, e.r.e)})` });
    }
  });
  return edit(source, edits);
}

/** "days until x" counts down to x; "actual is 6 minutes after planned" runs from planned to actual. */
function differenceDirection(source: string, request: string, derived: boolean): string {
  const root = tryParse(source);
  if (!root) return source;
  const down = COUNTS_DOWN.test(request), up = COUNTS_UP.test(request);
  const edits: Edit[] = [];
  walkExpr(root, (e) => {
    if (e.k !== "call" || !BETWEEN.has(fnOf(e)) || e.args.length !== 2) return;
    const [a, b] = e.args;
    const x = columnOf(a), y = columnOf(b);
    if (derived && down !== up && ((down && x && isNow(b)) || (up && isNow(a) && y))) edits.push(swapped(source, e));
    if (!x || !y) return;
    const says = (first: string, word: string, second: string) => new RegExp(`\\b${escapeRe(first)}\\b[^.;]{0,40}\\b${word}\\s+(?:the\\s+)?${escapeRe(second)}\\b`, "i").test(request);
    const yLater = says(y, "(?:after|later than|behind)", x) || says(x, "before", y);
    const xLater = says(x, "(?:after|later than|behind)", y) || says(y, "before", x);
    if (xLater && !yLater) edits.push(swapped(source, e));
  });
  return edit(source, edits);
}

/** Saturday and Sunday are not written inside a date like 2027-10-16. */
const ASKS_WEEKEND = /\bweekends?\b|\bsaturdays?\s+(?:or|and)\s+(?:a\s+)?sundays?\b/i;
/** Weekday functions of other languages count days from different starts; the question is only whether it is a weekend. */
function weekdayFunction(source: string, request: string, holdsDates: (c: string) => boolean): string {
  if (!ASKS_WEEKEND.test(request) || !/\b(?:wday|dow|isodow|day_?of_?week|weekday|strftime)\b/i.test(source) || /weekday\([^()]*\)\s*(?:==|in)\s*\[?'/i.test(source)) return source;
  const columns = [...new Set(source.match(/[A-Za-z_]\w*/g) ?? [])].filter(holdsDates);
  return columns.length === 1 ? `is_weekend(${printName(columns[0])})` : source;
}
const saysWeekend = (pattern: string) => /sat/i.test(pattern) && /sun/i.test(pattern);
function weekend(source: string, holdsDates: (c: string) => boolean): string {
  const root = tryParse(source);
  if (!root) return source;
  const edits: Edit[] = [];
  walkExpr(root, (e) => {
    if (e.k !== "call" || fnOf(e) !== "matches" || e.args.length !== 2 || e.args[1].k !== "lit") return;
    const c = columnOf(e.args[0]);
    if (c && holdsDates(c) && saysWeekend(String(e.args[1].v))) edits.push({ s: e.s, e: e.e, text: `is_weekend(${printName(c)})` });
  });
  return edit(source, edits);
}

/** A CSV cell is never null, only empty. */
function emptyCells(source: string, onlyEmpty: (c: string) => boolean): string {
  const root = tryParse(source);
  if (!root) return source;
  const edits: Edit[] = [];
  walkExpr(root, (e) => {
    const c = e.k === "call" && fnOf(e) === "is_null" ? columnOf(e.args[0]) : undefined;
    if (c && onlyEmpty(c)) edits.push({ s: e.s, e: e.e, text: `is_empty(${printName(c)})` });
  });
  return edit(source, edits);
}

const DIGITS: Record<string, number> = { one: 1, two: 2, three: 3, "1": 1, "2": 2, "3": 3 };
/** "one decimal" beside a round() that keeps none. */
function decimals(source: string, digits: number): string {
  const root = tryParse(source);
  if (!root) return source;
  const edits: Edit[] = [];
  walkExpr(root, (e) => {
    if (e.k === "call" && fnOf(e) === "round" && e.args.length === 1) edits.push({ s: e.s, e: e.e, text: `${source.slice(e.s, e.args[0].e)}, ${digits})` });
  });
  return edit(source, edits);
}

/** round(mean(x)) loses the half nobody asked to lose. */
function wholeNumbers(source: string): string {
  const e = tryParse(source);
  return e?.k === "call" && fnOf(e) === "round" && e.args.length === 1 && e.args[0].k === "call" && ["mean", "median"].includes(fnOf(e.args[0])) ? source.slice(e.args[0].s, e.args[0].e) : source;
}

const SEPARATORS: [RegExp, string][] = [[/semi-?colons?|(?:^|\s)['"`]?;['"`]?[- ]?(?:separated|delimited)/i, ";"], [/\bpipes?\b[- ]?(?:separated|delimited)|separated by (?:a )?pipes?/i, "|"], [/comma[- ](?:separated|delimited)|separated by commas/i, ","]];
/** Counting per word of a "red;blue" cell needs one row per word. */
function splitLists(steps: Step[], request: string, first: Table | undefined): Step[] | undefined {
  const sep = SEPARATORS.find(([r]) => r.test(request))?.[1];
  const at = steps.findIndex((s) => s.op === "summarize" && s.by?.length === 1);
  if (!sep || at < 0 || !first || steps.some((s) => s.op === "unnest" || s.op === "lines" || s.from || s.as)) return undefined;
  const step = steps[at] as Extract<Step, { op: "summarize" }>;
  const by = step.by![0];
  // The group column, followed back through derives that copy or split it.
  let source = by, made = -1;
  for (let i = at - 1; i >= 0; i--) {
    const s = steps[i];
    if (s.op !== "derive" || !(source in s.set)) continue;
    const e = tryParse(s.set[source]);
    const from = e && (columnOf(e) ?? (e.k === "call" && fnOf(e) === "split" ? columnOf(e.args[0]) : undefined));
    if (!from) return undefined;
    made = i;
    source = from;
  }
  if (!first.columns.includes(source) || !first.rows.some((r) => typeof r[source] === "string" && (r[source] as string).includes(sep))) return undefined;
  const before = steps.slice(0, at).flatMap((s, i): Step[] => {
    if (i < made || s.op !== "derive" || !(by in s.set)) return [s];
    const { [by]: _copy, ...set } = s.set;
    void _copy;
    return Object.keys(set).length ? [{ ...s, set }] : [];
  });
  return [
    ...before,
    { op: "derive", set: { [by]: `split(${printName(source)}, ${quoteText(sep)})` } },
    { op: "unnest", column: by },
    { op: "derive", set: { [by]: `trim(${printName(by)})` } },
    { op: "filter", where: `not is_empty(${printName(by)})` },
    ...steps.slice(at),
  ];
}

/** "unnest" on a cell like "red;blue" has to split it first. */
function splitFirst(steps: Step[], request: string, first: Table | undefined): Step[] | undefined {
  const at = steps.findIndex((s) => s.op === "unnest");
  const step = steps[at];
  if (step?.op !== "unnest" || !first?.columns.includes(step.column) || steps.slice(0, at).some((s) => s.op !== "filter" && s.op !== "sort")) return undefined;
  const cells = first.rows.map((r) => r[step.column]).filter((v): v is string => typeof v === "string" && v !== "");
  const sep = SEPARATORS.find(([r]) => r.test(request))?.[1] ?? [";", "|"].find((c) => cells.some((v) => v.includes(c))) ?? (/\bwords?\b/i.test(request) && /word/i.test(step.into ?? "") ? " " : undefined);
  if (!sep || !cells.some((v) => v.includes(sep))) return undefined;
  const into = step.into ?? step.column;
  return [
    ...steps.slice(0, at),
    { op: "derive", set: { [into]: `split(${printName(step.column)}, ${quoteText(sep)})` } },
    { op: "unnest", column: into },
    { op: "derive", set: { [into]: `trim(${printName(into)})` } },
    ...steps.slice(at + 1),
  ];
}

/** Totals of the whole table that later steps still compare with single rows. */
function keepRows(recipe: Recipe, tables: Record<string, Table>): Recipe | undefined {
  const { before } = columnsBefore(recipe, tables);
  const at = recipe.steps.findIndex((s) => s.op === "summarize" && !s.by?.length);
  if (at < 0 || recipe.steps.some((s) => s.from || s.as)) return undefined;
  const step = recipe.steps[at] as Extract<Step, { op: "summarize" }>;
  const lost = new Set(before[at].filter((c) => !(c in step.set)));
  const wants = recipe.steps.slice(at + 1).some((s) => {
    const e = s.op === "filter" ? tryParse(s.where) : undefined;
    let hit = false;
    if (e) walkExpr(e, (x) => { const c = columnOf(x); if (c && lost.has(c)) hit = true; });
    return hit;
  });
  if (!wants || Object.keys(step.set).some((k) => before[at].includes(k))) return undefined;
  const made = Object.keys(step.set);
  const steps = recipe.steps.map((s, i): Step => (i === at ? { op: "derive", set: step.set } : s));
  const chosen = steps.slice(at + 1).some((s) => s.op === "select" || s.op === "summarize");
  const outputs = recipe.outputs.map((o) => (o.kind === "file" && !o.columns && !chosen && o.format !== "text" ? { ...o, columns: before[at].filter((c) => !made.includes(c)) } : o));
  return { ...recipe, steps, outputs };
}

/** count() written after the table was already reduced to one row counts that one row. */
function countEarlier(steps: Step[]): Step[] | undefined {
  const at = steps.findIndex((s) => s.op === "summarize" && !s.by?.length);
  if (at < 0) return undefined;
  const next = steps.map((s) => ({ ...s })) as Step[];
  const whole = next[at] as Extract<Step, { op: "summarize" }>;
  let moved = false;
  for (let i = at + 1; i < next.length; i++) {
    const s = next[i];
    if (s.op === "select") continue;
    if (s.op !== "derive" || s.from) break;
    const late = Object.entries(s.set).filter(([k, v]) => { const e = tryParse(v); return !!e && usesAggregate(e) && !hasColumn(e) && !(k in whole.set); });
    if (!late.length) continue;
    whole.set = { ...whole.set, ...Object.fromEntries(late) };
    for (let j = at + 1; j < i; j++) { const c = next[j]; if (c.op === "select") c.columns = [...c.columns, ...late.map(([k]) => k)]; }
    s.set = Object.fromEntries(Object.entries(s.set).filter(([k]) => !late.some(([l]) => l === k)));
    moved = true;
  }
  return moved ? next.filter((s) => s.op !== "derive" || Object.keys(s.set).length) : undefined;
}

/** A group's sum over the same group's sum is always 100%; the share is of the whole. */
function shareOfAll(steps: Step[]): Step[] | undefined {
  const at = steps.findIndex((s) => s.op === "summarize" && !!s.by?.length);
  const next = steps[at + 1];
  if (at < 0 || next?.op !== "derive") return undefined;
  const totals = Object.entries((steps[at] as Extract<Step, { op: "summarize" }>).set);
  const same = (a: string, b: string) => { const x = totals.find(([k]) => k === a), y = totals.find(([k]) => k === b); return !!x && !!y && x[1] === y[1]; };
  let hit = false;
  const set = Object.fromEntries(Object.entries(next.set).map(([k, v]) => {
    const root = tryParse(v);
    const edits: Edit[] = [];
    if (root) walkExpr(root, (e) => {
      if (e.k !== "bin" || e.op !== "/") return;
      const below = columnOf(e.r);
      if (!below) return;
      walkExpr(e.l, (x) => { const above = columnOf(x); if (above && same(above, below) && !edits.length) edits.push({ s: e.r.s, e: e.r.e, text: `sum(${printName(below)})` }); });
    });
    hit ||= edits.length > 0;
    return [k, edit(v, edits)];
  }));
  return hit ? steps.map((s, i) => (i === at + 1 ? ({ ...next, set } as Step) : s)) : undefined;
}

/**
 * A figure over all rows beside a name that repeats means one figure per name:
 * "bed to the median of height" is a median for each bed, and "its part of the
 * total" needs each bed added up first.
 */
function oncePerName(recipe: Recipe, tables: Record<string, Table>, request: string): Step[] | undefined {
  const at = recipe.steps.findIndex((s) => s.op === "derive" && Object.values(s.set).some((v) => { const e = tryParse(v); return !!e && usesAggregate(e); }));
  const made = recipe.steps[at]?.op === "derive" ? Object.keys((recipe.steps[at] as Extract<Step, { op: "derive" }>).set) : [];
  // Removing repeats afterwards says the same thing: one row per name.
  const steps = recipe.steps.filter((s, i) => i <= at || !(s.op === "sort" || s.op === "dedupe") || !s.by?.every((b) => !made.includes(b.replace(/`|\s+(?:asc|desc)\w*$/gi, "").trim())));
  const step = steps[at], choice = steps[at + 1];
  const out = recipe.outputs.find((o) => o.kind === "file");
  if (step?.op !== "derive" || recipe.outputs.length !== 1 || out?.kind !== "file" || steps.some((s) => s.op === "summarize" || s.op === "join" || s.from || s.as) || steps.length > at + 2) return undefined;
  const cols = choice?.op === "select" ? choice.columns : !choice ? out.columns : undefined;
  const first = tables[recipe.inputs[0].slot];
  const names = cols?.filter((c) => !(c in step.set)) ?? [];
  if (names.length !== 1 || cols!.length !== 1 + Object.keys(step.set).length || !first) return undefined;
  if (first.columns.includes(names[0])) {
    const values = first.rows.map((r) => r[names[0]]);
    if (new Set(values).size === values.length) return undefined;
  } else if (!/\b(?:per|each|every|how many)\b/i.test(request) || !steps.slice(0, at).some((s) => s.op === "derive" && names[0] in s.set)) return undefined;
  const known = columnsBefore(recipe, tables).before[at];
  // count(id) after id was left out still counts rows.
  const figures = Object.fromEntries(Object.entries(step.set).map(([k, v]) => { const e = tryParse(v); return [k, e?.k === "call" && fnOf(e) === "count" && e.args.length === 1 && !known.includes(columnOf(e.args[0]) ?? "") ? "count()" : v]; }));
  const parsed = Object.entries(step.set).map(([k, v]) => [k, v, tryParse(v)] as const);
  if (parsed.every(([, , e]) => e?.k === "call" && resolveName(e.fn) in AGGREGATES)) return [...steps.slice(0, at), { op: "summarize", by: names, set: figures }, ...steps.slice(at + 1)];
  // x / sum(x) for one column x.
  const [[, source, e]] = parsed;
  if (parsed.length !== 1 || !e) return undefined;
  const reads = new Set<string>();
  const totals: Call[] = [];
  walkExpr(e, (x) => { const c = columnOf(x); if (c) reads.add(c); if (x.k === "call" && resolveName(x.fn) in AGGREGATES) totals.push(x); });
  if (reads.size !== 1 || totals.length !== 1 || resolveName(totals[0].fn) !== "sum" || !source.includes("/")) return undefined;
  const x = [...reads][0];
  return [...steps.slice(0, at), { op: "summarize", by: names, set: { [x]: `sum(num(${printName(x)}))` } }, ...steps.slice(at)];
}

/** After one row of totals is left, choosing or sorting by the old columns can only fail. */
function lostColumns(recipe: Recipe, tables: Record<string, Table>): Recipe | undefined {
  const { before } = columnsBefore(recipe, tables);
  const at = recipe.steps.findIndex((s) => s.op === "summarize" && !s.by?.length);
  if (at < 0 || recipe.steps.some((s) => s.from || s.as)) return undefined;
  const made = Object.keys((recipe.steps[at] as Extract<Step, { op: "summarize" }>).set);
  const gone = (c: string) => before[at].includes(c) && !made.includes(c);
  let dropped = false;
  const steps = recipe.steps.filter((s, i) => {
    const bad = i > at && ((s.op === "select" && s.columns.every(gone)) || (s.op === "sort" && s.by.every((b) => gone(b.replace(/\s+(asc|desc)\w*$/i, "").trim()))));
    dropped ||= bad;
    return !bad;
  });
  if (!dropped) return undefined;
  const outputs = recipe.outputs.map((o) => (o.kind === "file" && o.format === "json" && typeof o.shape === "object" ? { ...o, shape: "row" as const } : o));
  return { ...recipe, steps, outputs };
}

const LATE = /\b(latest|newest|most recent|highest|largest|biggest|longest)\b/i;
const EARLY = /\b(earliest|oldest|lowest|smallest|first|shortest)\b/i;
/** Sorting newest first and then keeping the last row keeps the oldest. */
function keepWanted(steps: Step[], request: string): Step[] | undefined {
  const late = LATE.test(request), early = EARLY.test(request);
  if (late === early) return undefined;
  const at = steps.findIndex((s, i) => s.op === "dedupe" && !!s.by?.length && steps[i - 1]?.op === "sort");
  if (at < 0) return undefined;
  const dedupe = steps[at] as Extract<Step, { op: "dedupe" }>;
  const keys = (steps[at - 1] as Extract<Step, { op: "sort" }>).by.filter((k) => !dedupe.by!.includes(k.replace(/\s+(asc|desc)\w*$/i, "").trim()));
  if (!keys.length) return undefined;
  const falling = /\sdesc\w*$/i.test(keys[0]);
  const keep = falling === late ? "first" : "last";
  return (dedupe.keep ?? "first") === keep ? undefined : steps.map((s, i) => (i === at ? ({ ...dedupe, keep } as Step) : s));
}

/** lead == 'Greta' when the request names neither a lead nor Greta: a value copied from the sample rows. */
function inventedCondition(steps: Step[], request: string): Step[] {
  const said = (words: string) => words.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1).some((w) => new RegExp(`\\b${escapeRe(w.slice(0, Math.max(3, w.length - 2)))}`, "i").test(request));
  return steps.filter((s) => {
    if (s.op !== "filter") return true;
    const e = tryParse(s.where);
    if (e?.k !== "bin" || e.op !== "==") return true;
    const col = columnOf(e.l) ?? (e.l.k === "call" ? columnOf(e.l.args[0]?.k === "call" ? e.l.args[0].args[0] : e.l.args[0]) : undefined);
    return !col || e.r.k !== "lit" || typeof e.r.v !== "string" || e.r.v === "" || said(e.r.v) || said(col.replace(/_/g, " "));
  });
}

/** Rows the program worked out itself have no pattern to look for; a match there whose parts are unused only loses rows. */
function idleMatch(recipe: Recipe): Step[] {
  return recipe.steps.filter((s, i) => {
    if (s.op !== "match" || s.as || s.keep === "all" || !recipe.steps.slice(0, i).some((x) => x.op === "summarize")) return true;
    const parts = [...s.pattern.matchAll(/\(\?<([A-Za-z_]\w*)>/g)].map((m) => m[1]);
    const rest = JSON.stringify([recipe.steps.slice(i + 1), recipe.outputs]);
    return (parts.length ? parts : ["match"]).some((n) => new RegExp(`\\b${n}`).test(rest));
  });
}

/** "earliest first" and "by start time" need a sort while the start is still there. */
function timeOrder(recipe: Recipe, request: string, tables: Record<string, Table>): Step[] | undefined {
  if (recipe.steps.some((s) => s.op === "sort" || s.op === "summarize" || s.from || s.as) || !tables[recipe.inputs[0]?.slot]?.columns.includes("start")) return undefined;
  if (!/\bearliest (?:start )?first\b|\bby (?:start(?:ing)?(?: time)?|time)\b|\bin (?:time |chronological )?order\b|\bchronological/i.test(request)) return undefined;
  const at = recipe.steps.findIndex((s) => s.op === "select" || s.op === "limit");
  const sort: Step = { op: "sort", by: ["start"] };
  return at < 0 ? [...recipe.steps, sort] : [...recipe.steps.slice(0, at), sort, ...recipe.steps.slice(at)];
}

/** "one row per person": the repeats go, matching emails without regard to case or spaces. */
function oneRowPer(recipe: Recipe, request: string, first: Table | undefined): Step[] | undefined {
  const thing = /\bone (?:row|line|entry) (?:per|for (?:each|every)) (\w+)/i.exec(request)?.[1].toLowerCase();
  if (!thing || !first || recipe.steps.some((s) => s.from || s.as || !["filter", "derive", "select", "sort", "rename"].includes(s.op))) return undefined;
  const named = first.columns.find((c) => c.toLowerCase() === thing);
  const person = /^(?:person|people|contact|customer|user|member|guest|client)s?$/.test(thing) ? first.columns.find((c) => /^e-?mail(?:_address)?$/i.test(c)) : undefined;
  const key = named ?? person;
  const at = recipe.steps.findIndex((s) => s.op === "select" || s.op === "rename" || (s.op === "derive" && !!key && key in s.set));
  if (!key) return undefined;
  const steps: Step[] = [{ op: "derive", set: { [key]: `lower(trim(${printName(key)}))` } }, { op: "dedupe", by: [key], keep: "first" }];
  const add = named && !/e-?mail/i.test(key) ? steps.slice(1) : steps;
  return at < 0 ? [...recipe.steps, ...add] : [...recipe.steps.slice(0, at), ...add, ...recipe.steps.slice(at)];
}

/** "in age group order" sorts by that column when nothing else does. */
function namedOrder(recipe: Recipe, request: string, tables: Record<string, Table>): Step[] | undefined {
  const said = /\bin ([\w -]{2,40}?) order\b/i.exec(request)?.[1].toLowerCase().replace(/^(?:the|their|its) /, "").replace(/[ -]+/g, "_");
  if (!said || recipe.steps.some((s) => s.op === "sort" || s.op === "limit")) return undefined;
  const { before, final } = columnsBefore(recipe, tables);
  const column = final.find((c) => c.toLowerCase() === said);
  // The group was left out of the last step, though the file lists it.
  const last = recipe.steps.at(-1), out = recipe.outputs.find((o) => o.kind === "file");
  const group = before.at(-1)?.find((c) => c.toLowerCase() === said);
  if (!column && group && last?.op === "summarize" && !last.by?.length && out?.kind === "file" && out.columns?.includes(group)) return [...recipe.steps.slice(0, -1), { ...last, by: [group] }, { op: "sort", by: [printName(group)] }];
  return column ? [...recipe.steps, { op: "sort", by: [printName(column)] }] : undefined;
}

/** "map every screen to its total" and "an object of label to number" are keys and values. */
function keyToValue(recipe: Recipe, request: string, tables: Record<string, Table>): Recipe | undefined {
  if (!/\bdatafile,?\s+(?:(?:as|with|holding)\s+)?(?:an? )?(?!list|table|file|one|the\b)\w+ to (?!the\b|a\b|an\b|my\b|me\b)\w+|\bmap(?:s|ping)?\s+(?:every|each|of|from)?\s*(?:the\s+)?\w+\s+to\b|\bobject (?:of|from|mapping) \w+ to\b/i.test(request)) return undefined;
  const files = recipe.outputs.filter((o) => o.kind === "file" && o.format === "json");
  const o = files[0];
  if (files.length !== 1 || o.kind !== "file" || o.shape !== undefined || o.from) return undefined;
  const cols = o.columns ?? columnsBefore(recipe, tables).final;
  return cols.length === 2 ? { ...recipe, outputs: recipe.outputs.map((x) => (x === o ? { ...o, shape: { map: { key: cols[0], value: cols[1] } } } : x)) } : undefined;
}

/** The request spells the object out, {"month": ..., "orders": n}: one row with those fields, not month as a key. */
function writtenObject(recipe: Recipe, request: string, tables: Record<string, Table>): Recipe | undefined {
  const keys = templateKeys(request)?.keys;
  const files = recipe.outputs.filter((o) => o.kind === "file" && o.format === "json");
  const o = files[0];
  if (!keys || keys.length < 2 || files.length !== 1 || o.kind !== "file" || o.from || o.shape === "row") return undefined;
  const { final } = columnsBefore(recipe, tables);
  const have = typeof o.shape === "object" && "map" in o.shape ? (o.shape.map.value === undefined ? (o.columns ?? final) : [o.shape.map.key, o.shape.map.value]) : (o.columns ?? final);
  const missing = keys.filter((k) => !have.includes(k)), extra = have.filter((c) => !keys.includes(c));
  if (have.length !== keys.length || missing.length > 1 || missing.length !== extra.length) return undefined;
  const steps = [...recipe.steps];
  // Sorted but not cut: the one object is the first row.
  if (steps.some((s) => s.op === "sort") && !steps.some((s) => s.op === "limit")) steps.push({ op: "limit", n: 1 });
  if (missing.length) steps.push({ op: "rename", map: { [extra[0]]: missing[0] } });
  return { ...recipe, steps, outputs: recipe.outputs.map((x) => (x === o ? { kind: "file", name: o.name, format: o.format, columns: keys, shape: "row" as const } : x)) };
}

/** "a list of objects with id and name" and "a list of names" are different files. */
function listShape(recipe: Recipe, request: string, tables: Record<string, Table>): Recipe | undefined {
  const files = recipe.outputs.filter((o) => o.kind === "file" && o.format === "json");
  const o = files[0];
  if (files.length !== 1 || o.kind !== "file" || o.from) return undefined;
  const put = (next: typeof o, steps = recipe.steps) => ({ ...recipe, steps, outputs: recipe.outputs.map((x) => (x === o ? next : x)) });
  if (typeof o.shape === "object" && "values" in o.shape) {
    if (/\blist of (?:objects|records|rows)\b/i.test(request)) { const { shape: _shape, ...rest } = o; void _shape; return put(rest); }
    // A list gathered into one cell would be written as a list inside a list.
    const last = recipe.steps.at(-1);
    if (last?.op !== "summarize" || last.by?.length || last.from) return undefined;
    const e = tryParse(last.set[o.shape.values] ?? "");
    const inner = e?.k === "call" && fnOf(e) === "list" ? columnOf(e.args[0]) : undefined;
    return inner ? put({ ...o, shape: { values: inner } }, recipe.steps.slice(0, -1)) : undefined;
  }
  const cols = o.columns ?? columnsBefore(recipe, tables).final;
  return o.shape === "row" && cols.length === 1 && /\bas a list of\b/i.test(request) ? put({ ...o, shape: { values: cols[0] } }) : undefined;
}

/** "one lowercase email per line" describes the result, not only the comparison. */
function lowercased(recipe: Recipe, request: string, tables: Record<string, Table>): Recipe | undefined {
  const word = /\blower-?case(?:d)?\s+(\w+)/i.exec(request)?.[1].toLowerCase();
  if (!word || recipe.outputs.length !== 1 || recipe.steps.some((s) => s.from || s.as)) return undefined;
  const { before } = columnsBefore(recipe, tables);
  const at = recipe.steps.findIndex((_, i) => before[i].some((c) => c.toLowerCase() === word || `${c.toLowerCase()}s` === word));
  if (at < 0) return undefined;
  const col = before[at].find((c) => c.toLowerCase() === word || `${c.toLowerCase()}s` === word)!;
  if (recipe.steps.some((s) => s.op === "derive" && Object.values(s.set).some((v) => /\blower(?:case)?\(/i.test(v)))) return undefined;
  return { ...recipe, steps: [...recipe.steps.slice(0, at), { op: "derive", set: { [col]: `lower(${printName(col)})` } }, ...recipe.steps.slice(at)] };
}

const UNIT = /^(?:every\s+)?(?:\d{1,3}\s+)?(?:day|daily|weekday|workday|week|weekly|biweekly|fortnight|month|monthly|quarter|quarterly|year|yearly|annually)s?$/i;

export function repairByWording(input: Recipe, ctx: { request: string; intent: TypedIntent; tables: Record<string, Table>; now?: string }): Repaired {
  const { tables } = ctx;
  const request = withoutQuoted(ctx.request);
  const notes: string[] = [];
  let recipe = input;
  const note = (next: Recipe | undefined, text: string) => {
    if (next && JSON.stringify(next) !== JSON.stringify(recipe)) {
      recipe = next;
      notes.push(text);
    }
  };
  const steps = (next: Step[] | undefined) => next && { ...recipe, steps: next };
  const first = tables[recipe.inputs[0]?.slot];
  const source = (c: string) => Object.values(tables).filter((t) => t.columns.includes(c)).flatMap((t) => t.rows.slice(0, 2000).map((r) => r[c]));
  const holdsDates = (c: string) => { const v = source(c).filter((x) => x !== null && x !== ""); return v.length > 0 && v.every((x) => typeof x === "string" && /^\d{4}-\d{2}-\d{2}/.test(x)); };
  const side = (c: string): "past" | "future" | undefined => {
    if (!ctx.now || !holdsDates(c)) return undefined;
    const v = source(c).filter((x): x is string => typeof x === "string" && x !== "");
    const at = (x: string) => (x.length > 10 ? x : `${x}T00:00:00Z`);
    return v.every((x) => at(x) <= ctx.now!) ? "past" : v.every((x) => at(x) > ctx.now!) ? "future" : undefined;
  };
  const onlyEmpty = (c: string) => { const v = source(c); return v.includes("") && !v.includes(null) && !v.includes(undefined as never); };

  note(mapExprs(recipe, tables, quoteDates), "read a written date as a date");
  // The repeat of an "occurrences" step is a word, not a column.
  note(steps(recipe.steps.map((s) => (s.op === "occurrences" && UNIT.test(s.every.trim()) && !first?.columns.includes(s.every.trim()) ? { ...s, every: quoteText(s.every.trim()) } : s))), "read the repeat as a length of time");
  // A pattern whose groups were named beside it.
  note(steps(recipe.steps.map((s) => {
    if (s.op !== "match" || !s.as || /\(\?</.test(s.pattern)) return s;
    const names = s.as.split(/[\s,]+/).filter(Boolean);
    const groups = [...s.pattern.matchAll(/\\.|\[(?:\\.|[^\]])*\]|\((?!\?)/g)].filter((m) => m[0] === "(");
    if (names.length < 2 || groups.length !== names.length || !names.every((n) => /^[A-Za-z_]\w*$/.test(n))) return s;
    const pattern = edit(s.pattern, groups.map((m, i) => ({ s: m.index, e: m.index + 1, text: `(?<${names[i]}>` })));
    const { as: _as, ...rest } = s;
    void _as;
    return { ...rest, pattern };
  })), "named the pattern's parts");
  note(steps(recipe.steps.map((s) => (s.op === "match" && holdsDates(s.column) && saysWeekend(s.pattern) && !recipe.steps.some((x) => x.from || x.as) ? { op: "filter", where: `is_weekend(${printName(s.column)})` } : s))), "looked up the weekday of each date");

  note(steps(recipe.steps.map((s) => (s.op === "filter" ? { ...s, where: weekdayFunction(s.where, request, holdsDates) } : s))), "looked up the weekday of each date");
  note(mapExprs(recipe, tables, (x) => weekend(x, holdsDates)), "looked up the weekday of each date");
  note(mapExprs(recipe, tables, (x) => emptyCells(x, onlyEmpty)), "counts an empty cell as missing");
  note(steps(recipe.steps.map((s) => (s.op === "filter" ? { ...s, where: differenceDirection(filterDirection(s.where, request, side), request, false) } : s.op === "derive" ? { ...s, set: Object.fromEntries(Object.entries(s.set).map(([k, v]) => [k, differenceDirection(v, request, true)])) } : s))), "measured the time in the direction the request describes");
  const places = /\b(one|two|three|[123])[- ]decimals?\b/i.exec(request)?.[1].toLowerCase();
  if (places) note(mapExprs(recipe, tables, (x) => decimals(x, DIGITS[places])), `rounded to ${places} decimal${DIGITS[places] > 1 ? "s" : ""}, as asked`);
  if (/\bHH:MM\b/i.test(request))
    note(mapExprs(recipe, tables, (x) => { const e = tryParse(x); return e?.k === "call" && fnOf(e) === "hour" ? `time_of_day(${x.slice(e.args[0].s, e.args[0].e)})` : x; }), "wrote the time as hours and minutes");

  if (!/\b(?:round\w*|decimals?|whole|nearest|integers?|percent\w*|digits?)\b|%/i.test(request)) note(mapExprs(recipe, tables, wholeNumbers), "kept the exact figure; the request doesn't ask for rounding");
  // Only the first memory step sees every item; a later one would forget on other columns.
  const memory = recipe.steps.findIndex((s) => s.op === "unseen");
  note(steps(recipe.steps.filter((s, i) => s.op !== "unseen" || i === memory)), "remembers each item once");
  note(steps(inventedCondition(recipe.steps, ctx.request)), "dropped a condition the request doesn't mention");
  note(steps(idleMatch(recipe)), "dropped a pattern that nothing used");
  note(steps(keepWanted(recipe.steps, request)), "keeps the row the request asks for from each group");
  note(steps(splitFirst(recipe.steps, ctx.request, first)), "split each list so that every entry is counted");
  note(steps(splitLists(recipe.steps, ctx.request, first)), "split each list so that every entry is counted");
  note(keepRows(recipe, tables), "compares each row with the whole table's figure");
  note(lostColumns(recipe, tables), "dropped a choice of columns that are no longer there");
  note(steps(oncePerName(recipe, tables, request)), "worked out one figure for each name");
  note(steps(countEarlier(recipe.steps)), "counts the rows before they are added up");
  note(steps(shareOfAll(recipe.steps)), "divides by the total of all groups");

  // Pairs were asked for but only one side is used: the other event would go missing.
  const later = JSON.stringify([recipe.steps.filter((s) => s.op !== "overlaps"), recipe.outputs]);
  if (!later.includes("other_") && !/\bpairs?\b/i.test(request)) note(steps(recipe.steps.map((s) => {
    if (s.op !== "overlaps" || !s.pairs) return s;
    const { pairs: _pairs, ...rest } = s;
    void _pairs;
    return rest;
  })), "lists every overlapping event once");

  note(steps(timeOrder(recipe, request, tables)), "put the rows in time order, as asked");
  note(steps(oneRowPer(recipe, request, first)), "kept one row for each, as asked");
  note(steps(namedOrder(recipe, request, tables)), "put the rows in the order the request names");
  note(keyToValue(recipe, request, tables), "wrote keys and values, as asked");
  note(writtenObject(recipe, ctx.request, tables), "wrote one object with the fields the request spells out");
  note(listShape(recipe, request, tables), "wrote the kind of list the request asks for");
  note(lowercased(recipe, request, tables), "wrote the result in lower case, as asked");
  note(quotedMessage(recipe, ctx.request, tables, ctx.intent.once), "wrote the message exactly as the request quotes it");
  note(wordedArguments(recipe, ctx.request), "used the row's own value where the draft wrote its name or left it out");
  note({ ...recipe, outputs: recipe.outputs.filter((o, i) => o.kind !== "action" || !recipe.outputs.slice(0, i).some((p) => JSON.stringify(p) === JSON.stringify(o))) }, "dropped a repeated call");
  note(listedColumns(recipe, ctx.request, tables), "wrote the columns the request lists");
  note(oneSided(recipe, request, tables), "lists every overlapping event once");
  return { recipe, notes };
}

/** Pairs whose other side was chosen and then left out of the file. */
function oneSided(recipe: Recipe, request: string, tables: Record<string, Table>): Recipe | undefined {
  const at = recipe.steps.findIndex((s) => s.op === "overlaps" && !!s.pairs);
  if (at < 0 || /\bpairs?\b/i.test(request) || recipe.outputs.length !== 1) return undefined;
  const o = recipe.outputs[0];
  if (o.kind !== "file" || typeof o.shape === "object") return undefined;
  if ((o.columns ?? columnsBefore(recipe, tables).final).some((c) => c.startsWith("other_"))) return undefined;
  const rest = recipe.steps.map((s, i): Step => {
    if (i === at && s.op === "overlaps") { const { pairs: _pairs, ...one } = s; void _pairs; return one; }
    return i > at && s.op === "select" ? { ...s, columns: s.columns.filter((c) => !c.startsWith("other_")) } : s;
  });
  return JSON.stringify(rest).includes("other_") ? undefined : { ...recipe, steps: rest };
}

/** A quoted message such as '<name> is low' is built from those columns as soon as they exist. */
function quotedMessage(recipe: Recipe, request: string, tables: Record<string, Table>, once: boolean): Recipe | undefined {
  const found = [...request.matchAll(/(['"\u2018\u201c])([^'"\u2018\u2019\u201c\u201d]*<[a-z_][\w ]*>[^'"\u2018\u2019\u201c\u201d]*)['"\u2019\u201d]/gi)].map((m) => m[2]);
  const calls = recipe.outputs.filter((o) => o.kind === "action");
  if (found.length !== 1 || calls.length !== 1 || recipe.steps.some((s) => s.from || s.as)) return undefined;
  const call = calls[0];
  if (call.kind !== "action" || call.from) return undefined;
  const slot = ["text", "body", "message"].find((k) => k in call.args);
  if (!slot) return undefined;
  const { before, final } = columnsBefore(recipe, tables);
  // '<n> emails this week' beside a single total: n is that total.
  const total = recipe.steps.findIndex((s) => s.op === "summarize" && !s.by?.length && Object.keys(s.set).length === 1);
  const figure = total >= 0 ? Object.keys((recipe.steps[total] as Extract<Step, { op: "summarize" }>).set)[0] : undefined;
  const called = (n: string) => (figure && /^(?:n|number|count|total|x)$/i.test(n) ? figure : n);
  const names = [...found[0].matchAll(/<([^>]+)>/g)].map((m) => called(m[1]));
  const after = [...before.slice(1), final];
  const has = (cols: string[]) => names.every((n) => cols.includes(n));
  const at = before.length && has(before[0]) ? -1 : after.findIndex(has);
  if (at < 0 && !(before.length ? has(before[0]) : has(final))) return undefined;
  // Everything later that only formats is replaced by the message itself; steps that choose rows stay.
  const others = Object.entries(call.args).filter(([k]) => k !== slot).map(([, v]) => tryParse(v));
  if (others.some((e) => !e || hasColumn(e))) return undefined;
  const steps = [...recipe.steps.slice(0, at + 1)];
  for (const s of recipe.steps.slice(at + 1)) {
    if (s.op === "select" || s.op === "rename" || s.op === "derive" || s.op === "match" || s.op === "drop") continue;
    if (s.op !== "filter" && s.op !== "unseen" && s.op !== "sort" && s.op !== "limit") return undefined;
    steps.push(s);
  }
  const parts = found[0].split(/(<[^>]+>)/).filter(Boolean).map((p) => (/^<.+>$/.test(p) ? printName(called(p.slice(1, -1))) : quoteText(p)));
  const message = parts.length === 1 ? parts[0] : `concat(${parts.join(", ")})`;
  // One call for the whole table is remembered by what it says.
  if (once && total >= 0 && total <= at && !steps.some((s) => s.op === "unseen")) steps.push({ op: "unseen", by: [message] });
  const next = { ...recipe, steps, outputs: recipe.outputs.map((o) => (o === call ? { ...call, args: { ...call.args, [slot]: message } } : o)) };
  // A kept step may read a column that a dropped one made.
  const left = columnsBefore(next, tables).before;
  const broken = next.steps.some((s, i) => {
    const sources = s.op === "filter" ? [s.where] : s.op === "unseen" ? s.by : s.op === "sort" ? s.by.map((b) => b.replace(/\s+(asc|desc)\w*$/i, "")) : [];
    let bad = false;
    for (const x of sources) { const e = tryParse(x); if (!e) bad = true; else walkExpr(e, (y) => { const c = columnOf(y); if (c && !left[i].includes(c)) bad = true; }); }
    return bad;
  });
  return broken ? undefined : next;
}

function wordedArguments(recipe: Recipe, request: string): Recipe {
  const { final } = columnsBefore(recipe, {});
  let steps = recipe.steps;
  const outputs = recipe.outputs.map((o) => {
    if (o.kind !== "action") return o;
    const args = { ...o.args };
    for (const [k, v] of Object.entries(args)) {
      const e = tryParse(v);
      // body: 'body' where a step made a column of that name.
      if (e?.k === "lit" && e.v === k && recipe.steps.some((s) => s.op === "derive" && k in s.set)) {
        args[k] = printName(k);
        const made = steps.findIndex((s) => s.op === "derive" && k in s.set);
        steps = steps.map((s, i) => (i > made && s.op === "select" && !s.columns.includes(k) ? { ...s, columns: [...s.columns, k] } : s));
      }
      // subject 'About your course' is the exact text.
      const exact = new RegExp(`\\b${escapeRe(k)}(?: is| of|:)?\\s+(?:'([^'<>{}]+)'(?!\\w)|["\u201c]([^"\u201d<>{}]+)["\u201d])(?!\\s*(?:plus\\b|\\+|followed\\b|then\\b|and (?:then )?(?:the|its)\\b))`, "i").exec(request);
      if (exact) args[k] = quoteText(exact[1] ?? exact[2]);
      // "device as the title"
      const said = new RegExp(`\\b([A-Za-z_]\\w*) as (?:the |its )?${escapeRe(k)}\\b`, "i").exec(request)?.[1];
      if (said && e?.k === "call" && fnOf(e) === "concat") {
        const cols = new Set<string>();
        walkExpr(e, (x) => { const c = columnOf(x); if (c) cols.add(c); });
        if (cols.size === 1 && [...cols][0].toLowerCase() === said.toLowerCase()) args[k] = printName([...cols][0]);
      }
    }
    // "Total: " with one figure worked out and never said.
    const parsed = Object.entries(args).map(([k, v]) => [k, tryParse(v)] as const);
    const last = steps.at(-1);
    if (last?.op === "summarize" && !last.by?.length && final.length === 1 && parsed.every(([, e]) => e?.k === "lit")) {
      const open = parsed.find(([, e]) => e?.k === "lit" && typeof e.v === "string" && /:\s*$/.test(e.v));
      if (open) args[open[0]] = `concat(${args[open[0]]}, ${printName(final[0])})`;
    }
    return { ...o, args };
  });
  return { ...recipe, steps, outputs };
}

const COUNT_NAME = /^(?:rows|row_count|count|number_of_rows|n)$/i;
/** The file should hold the listed columns, in that order; one differently named column is the missing one. */
function listedColumns(recipe: Recipe, request: string, tables: Record<string, Table>): Recipe | undefined {
  const files = recipe.outputs.filter((o) => o.kind === "file" && o.format !== "text" && !(typeof o.shape === "object"));
  const list = namedColumns(request, [...Object.values(tables).flatMap((t) => t.columns), ...columnsBefore(recipe, tables).final])?.columns;
  if (!list || files.length !== 1 || new Set(list).size !== list.length) return undefined;
  const out = files[0] as Extract<Recipe["outputs"][number], { kind: "file" }>;
  if (out.from) return undefined;
  const { final } = columnsBefore(recipe, tables);
  let steps = recipe.steps;
  let have = out.columns ?? final;
  let missing = list.filter((c) => !have.includes(c));
  if (missing.length === 1 && have.length === list.length - 1 && COUNT_NAME.test(missing[0])) {
    const at = steps.findIndex((s) => s.op === "summarize" && !s.by?.length);
    if (at >= 0 && !steps.slice(at + 1).some((s) => s.op !== "derive" && s.op !== "select" && s.op !== "limit" && s.op !== "sort")) {
      steps = steps.map((s, i) => (i === at && s.op === "summarize" ? { ...s, set: { [missing[0]]: "count()", ...s.set } } : i > at && s.op === "select" ? { ...s, columns: [...s.columns, missing[0]] } : s));
      have = [...have, missing[0]];
      missing = [];
    }
  }
  const extra = have.filter((c) => !list.includes(c));
  if (missing.length === 1 && extra.length === 1 && !final.includes(missing[0])) steps = [...steps, { op: "rename", map: { [extra[0]]: missing[0] } }];
  else if (missing.length) return undefined;
  if (!missing.length && !extra.length && have.join() === list.join() && steps === recipe.steps) return undefined;
  return { ...recipe, steps, outputs: recipe.outputs.map((o) => (o === out ? { ...out, columns: list } : o)) };
}
