/**
 * Host repairs: slips a small model makes over and over, each with exactly one
 * sensible correction. They are applied before the draft is judged, are shown
 * as "Host repair" on the build, and change the program the person reviews,
 * never the check that judges it.
 */
import { parseExpr, isPlainName, printName, quoteText, walkExpr, type Expr } from "../recipe/expr";
import type { Diagnostic } from "../recipe/diagnostics";
import type { Output, Recipe, Step } from "../recipe/schema";
import type { Json, Table } from "../table";
import type { TypedIntent } from "./intent";

export type RepairContext = {
  request: string;
  intent: TypedIntent;
  tables: Record<string, Table>;
  /** connected operations a draft may call */
  actions: string[];
};
export type Repaired = { recipe: Recipe; notes: string[] };

/** Columns available before each step, and after the last one. Unknown sources give []. */
export function columnsBefore(recipe: Recipe, tables: Record<string, { columns: string[] }>): { before: string[][]; final: string[] } {
  const known: Record<string, string[]> = Object.fromEntries(recipe.inputs.map((i) => [i.slot, tables[i.slot]?.columns ?? []]));
  let current = recipe.inputs[0]?.slot ?? "";
  const before: string[][] = [];
  const add = (cols: string[], more: string[]) => [...cols, ...more.filter((c) => !cols.includes(c))];
  recipe.steps.forEach((s, i) => {
    const cols = known[s.from ?? current] ?? [];
    before.push(cols);
    let next = cols;
    if (s.op === "derive") next = add(cols, Object.keys(s.set));
    else if (s.op === "select") next = s.columns;
    else if (s.op === "drop") next = cols.filter((c) => !s.columns.includes(c));
    else if (s.op === "rename") next = cols.map((c) => s.map[c] ?? c);
    else if (s.op === "summarize") next = [...(s.by ?? []), ...Object.keys(s.set)];
    else if (s.op === "join" && s.kind !== "anti" && s.kind !== "semi") {
      const keys = Array.isArray(s.on) ? s.on : Object.values(s.on);
      next = [...cols, ...(known[s.with] ?? []).filter((c) => !keys.includes(c)).map((c) => (cols.includes(c) ? `${s.with}.${c}` : c))];
    } else if (s.op === "unnest" || s.op === "lines") next = add(cols, [s.into ?? s.column]);
    else if (s.op === "occurrences") next = add(cols, [s.into ?? "occurs_on"]);
    else if (s.op === "overlaps" && s.pairs) next = [...cols, ...cols.map((c) => `other_${c}`)];
    else if (s.op === "match") next = add(cols, [...s.pattern.matchAll(/\(\?<([A-Za-z_]\w*)>/g)].map((m) => m[1]));
    else if (s.op === "union") next = add(cols, known[s.with] ?? []);
    current = s.as ?? `step${i + 1}`;
    known[current] = next;
  });
  return { before, final: known[current] ?? [] };
}

/** Rewrite every expression of a recipe; f sees the columns in scope. */
export function mapExprs(recipe: Recipe, tables: Record<string, Table>, f: (source: string, columns: string[], at: "step" | "arg") => string): Recipe {
  const { before, final } = columnsBefore(recipe, tables);
  const over = (m: Record<string, string>, cols: string[], at: "step" | "arg" = "step") => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, f(v, cols, at)]));
  const steps = recipe.steps.map((s, i): Step => {
    const c = before[i];
    switch (s.op) {
      case "filter":
        return { ...s, where: f(s.where, c, "step") };
      case "derive": {
        let cols = c;
        const set: Record<string, string> = {};
        for (const [k, v] of Object.entries(s.set)) {
          set[k] = f(v, cols, "step");
          if (!cols.includes(k)) cols = [...cols, k];
        }
        return { ...s, set };
      }
      case "summarize":
        return { ...s, set: over(s.set, c) };
      case "sort":
        return { ...s, by: s.by.map((b) => { const m = /^(.*?)(\s+(?:desc|asc)\w*)?$/i.exec(b.trim())!; return f(m[1], c, "step") + (m[2] ?? ""); }) };
      case "dedupe":
        return s.by ? { ...s, by: s.by.map((b) => f(b, c, "step")) } : s;
      case "unseen":
        return { ...s, by: s.by.map((b) => f(b, c, "step")) };
      case "overlaps":
        return { ...s, start: f(s.start, c, "step"), end: f(s.end, c, "step"), ...(s.by ? { by: s.by.map((b) => f(b, c, "step")) } : {}) };
      case "occurrences":
        return { ...s, start: f(s.start, c, "step"), every: f(s.every, c, "step"), until: f(s.until, c, "step") };
      default:
        return s;
    }
  });
  const outputs = recipe.outputs.map((o): Output => (o.kind === "action" ? { ...o, args: over(o.args, final, "arg") } : o));
  return { ...recipe, steps, outputs };
}

export const tryParse = (source: string): Expr | undefined => {
  try {
    return parseExpr(source);
  } catch {
    return undefined;
  }
};
export const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** full name -> `full name`, only where the source doesn't parse without it. */
export function quoteSpacedColumns(source: string, columns: string[]): string {
  if (tryParse(source)) return source;
  const odd = columns.filter((c) => !isPlainName(c)).sort((a, b) => b.length - a.length);
  if (!odd.length) return source;
  const parts = source.split(/('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`[^`]*`)/);
  const next = parts.map((p, i) => (i % 2 ? p : odd.reduce((t, c) => t.replace(new RegExp(`(?<![\\w\`])${escapeRe(c)}(?![\\w\`])`, "g"), `\`${c}\``), p))).join("");
  return tryParse(next) ? next : source;
}

/** Placeholder spellings models borrow from other languages. */
const HOLES = [/\$\{\s*([\w. -]+?)\s*\}/, /\{\{\s*([\w. -]+?)\s*\}\}/, /\{\s*([\w. -]+?)\s*\}/, /<([\w. -]+?)>/, /%\(?(\w+)\)?[%s]/, /\$([A-Za-z_]\w*)/, /(?<=^|[\s'"(,]):([A-Za-z_]\w*):?/, /\[([A-Za-z_]\w*)\]/];
const ANY_HOLE = new RegExp(HOLES.map((h) => h.source).join("|"), "g");

/** 'Order $id is late' -> concat('Order ', id, ' is late') when id is a column. */
export function fillTemplate(text: string, columns: string[]): string | undefined {
  // "$name" in double quotes inside the text: the quotes belonged to the template.
  text = text.replace(new RegExp(`"(${HOLES.map((h) => `(?:${h.source.replace(/\((?!\?)/g, "(?:")})`).join("|")})"`, "g"), "$1");
  const parts: string[] = [];
  let at = 0;
  let filled = false;
  for (const m of text.matchAll(ANY_HOLE)) {
    const name = m.slice(1).find((g) => g !== undefined)!.trim();
    const col = columns.find((c) => c === name) ?? columns.find((c) => c.toLowerCase() === name.toLowerCase() || c.toLowerCase() === name.split(".").at(-1)!.toLowerCase());
    if (!col) continue;
    if (m.index > at) parts.push(quoteText(text.slice(at, m.index)));
    parts.push(printName(col));
    at = m.index + m[0].length;
    filled = true;
  }
  if (!filled) return undefined;
  if (at < text.length) parts.push(quoteText(text.slice(at)));
  return parts.length === 1 ? parts[0] : `concat(${parts.join(", ")})`;
}

const PATTERN_FUNCTIONS = new Set(["matches", "extract", "regex_replace", "replace", "split", "split_part", "contains", "icontains", "starts_with", "ends_with"]);

/** Fill placeholders inside every text literal that isn't a pattern or a compared value. */
function fillLiterals(source: string, columns: string[]): string {
  const root = tryParse(source);
  if (!root) return source;
  const spots: { s: number; e: number; text: string }[] = [];
  const visit = (e: Expr) => {
    if (e.k === "lit" && typeof e.v === "string") {
      const next = fillTemplate(e.v, columns);
      if (next) spots.push({ s: e.s, e: e.e, text: next });
    } else if (e.k === "call") {
      if (!PATTERN_FUNCTIONS.has(e.fn)) e.args.forEach(visit);
    } else if (e.k === "list") e.items.forEach(visit);
  };
  visit(root);
  return spots.sort((a, b) => b.s - a.s).reduce((t, x) => t.slice(0, x.s) + x.text + t.slice(x.e), source);
}

/** An action argument as an expression: prose and templates become concat(). */
export function argument(source: string, columns: string[] = []): string {
  const quoted = quoteSpacedColumns(source, columns);
  const parsed = tryParse(quoted);
  // A lone word that is no column was meant as text.
  if (parsed?.k === "col" && parsed.path.length === 1 && columns.length && !columns.includes(parsed.path[0]) && !source.includes("`")) return quoteText(source);
  if (parsed) return fillLiterals(quoted, columns);
  const filled = fillTemplate(source, columns);
  if (filled) return filled;
  // Not an expression at all: the words themselves are the text.
  const parts: string[] = [];
  let rest = source;
  for (const m of source.matchAll(/\{\s*([^{}]*?)\s*\}/g)) {
    const at = rest.indexOf(m[0]);
    if (at > 0) parts.push(quoteText(rest.slice(0, at)));
    if (m[1]) parts.push(isPlainName(m[1]) ? m[1] : printName(m[1]));
    rest = rest.slice(at + m[0].length);
  }
  if (rest) parts.push(quoteText(rest));
  return parts.length === 1 ? parts[0] : `concat(${parts.join(", ")})`;
}

const REGEX_LOOK = /\[\^?[^\]]*(?:\w-\w|\\[dwsDWS])[^\]]*\]|\[\^[^\]]+\]|\\[dwsDWSb]|\(\?:|\.\*|\.\+/;
/** replace(x, '[^0-9]', '') was meant as a pattern: no real text contains it. */
function patternReplace(source: string): string {
  const root = tryParse(source);
  if (!root) return source;
  const spots: number[] = [];
  walkExpr(root, (e) => {
    if (e.k === "call" && e.fn === "replace" && e.args[1]?.k === "lit" && typeof e.args[1].v === "string" && REGEX_LOOK.test(e.args[1].v)) spots.push(e.s);
  });
  return spots.sort((a, b) => b - a).reduce((t, s) => t.slice(0, s) + "regex_" + t.slice(s), source);
}

/**
 * status == 'shipped' when the data says Shipped, SHIPPED and shipped: compare
 * without regard to case. Only when the exact text would miss present values.
 */
function foldCase(source: string, valuesOf: (column: string) => Set<string> | undefined): string {
  const root = tryParse(source);
  if (!root) return source;
  const spots: { s: number; e: number; text: string }[] = [];
  const fold = (col: Expr, lits: Expr[]): boolean => {
    if (col.k !== "col") return false;
    const values = valuesOf(col.path.join("."));
    if (!values) return false;
    return lits.some((l) => l.k === "lit" && typeof l.v === "string" && l.v !== "" && [...values].some((v) => v !== l.v && v.trim().toLowerCase() === (l.v as string).trim().toLowerCase()));
  };
  const lower = (l: Expr) => (l.k === "lit" && typeof l.v === "string" ? quoteText(l.v.trim().toLowerCase()) : "");
  walkExpr(root, (e) => {
    if (e.k !== "bin") return;
    if (e.op === "==" || e.op === "!=") {
      const [col, l] = e.l.k === "col" ? [e.l, e.r] : [e.r, e.l];
      if (fold(col, [l])) spots.push({ s: e.s, e: e.e, text: `lower(trim(${source.slice(col.s, col.e)})) ${e.op} ${lower(l)}` });
    } else if (e.op === "in" && e.r.k === "list" && e.r.items.every((i) => i.k === "lit" && typeof i.v === "string") && fold(e.l, e.r.items))
      spots.push({ s: e.s, e: e.e, text: `lower(trim(${source.slice(e.l.s, e.l.e)})) in [${e.r.items.map(lower).join(", ")}]` });
  });
  return spots.sort((a, b) => b.s - a.s).reduce((t, x) => t.slice(0, x.s) + x.text + t.slice(x.e), source);
}

const KEY_NAME = /^(?:id|_id|key|uuid|guid|sku|number|ref|\w+[_ ]?(?:id|key|no|number|ref))$/i;
/** The column that names one record: unique and never empty in the first input. */
function recordKey(table: Table | undefined): string | undefined {
  if (!table || table.rows.length < 1) return undefined;
  return table.columns.find((c) => {
    if (!KEY_NAME.test(c)) return false;
    const seen = new Set<Json>();
    for (const r of table.rows) {
      const v = r[c] ?? null;
      if (v === null || v === "" || seen.has(v)) return false;
      seen.add(v);
    }
    return true;
  });
}

function readsOf(step: Step): Set<string> {
  const out = new Set<string>();
  const add = (source: string) => {
    const e = tryParse(source);
    if (e) walkExpr(e, (x) => { if (x.k === "col") out.add(x.path[0]).add(x.path.join(".")); });
  };
  if (step.op === "filter") add(step.where);
  if (step.op === "derive" || step.op === "summarize") Object.values(step.set).forEach(add);
  if (step.op === "summarize") step.by?.forEach((b) => out.add(b));
  if (step.op === "sort") step.by.forEach((b) => add(b.replace(/\s+(desc|asc)\w*$/i, "")));
  if (step.op === "dedupe" || step.op === "unseen" || step.op === "overlaps") step.by?.forEach(add);
  if (step.op === "match" || step.op === "unnest" || step.op === "lines") out.add(step.column);
  if (step.op === "join") (Array.isArray(step.on) ? step.on : Object.keys(step.on)).forEach((c) => out.add(c));
  return out;
}

function lastWhere<T>(items: T[], test: (item: T, index: number) => boolean): number {
  for (let i = items.length - 1; i >= 0; i--) if (test(items[i], i)) return i;
  return -1;
}

const mentions = (request: string, column: string) => {
  const words = column.toLowerCase().split(/[_\s-]+/).filter(Boolean);
  const text = request.toLowerCase();
  return words.length > 0 && words.every((w) => new RegExp(`\\b${escapeRe(w.replace(/(e?s|ing|ed)$/, ""))}`).test(text));
};

/** Columns the program reads before any step has made them. */
function neededColumns(recipe: Recipe, before: string[][]): string[] {
  const made = new Set<string>();
  const need = new Set<string>();
  void before;
  for (const s of recipe.steps) {
    if (s.op === "join" || s.op === "union" || s.from) break;
    const sets = s.op === "derive" || s.op === "summarize" ? Object.keys(s.set) : [];
    const reads = readsOf(s);
    if (s.op === "select" || s.op === "drop") s.columns.forEach((c) => reads.add(c));
    for (const c of reads) if (!made.has(c) && !c.includes(".") && !sets.includes(c)) need.add(c);
    sets.forEach((c) => made.add(c));
    if (s.op === "match") for (const m of s.pattern.matchAll(/\(\?<([A-Za-z_]\w*)>/g)) made.add(m[1]);
    if (s.op === "unnest" || s.op === "lines") made.add(s.into ?? s.column);
    if (s.op === "rename") Object.entries(s.map).forEach(([a, b]) => (need.add(a), made.add(b)));
    if (s.op === "summarize") break;
  }
  if (!recipe.steps.length) for (const o of recipe.outputs) if (o.kind === "action") for (const a of Object.values(o.args)) { const e = tryParse(a); if (e) walkExpr(e, (x) => { if (x.k === "col") need.add(x.path[0]); }); }
  return [...need];
}

const BY = /^(.*\))\s+(?:by|over\s*\(\s*partition by)\s+`?([A-Za-z_][\w ]*?)`?\s*\)?$/i;

/** "sum(x) by region" means one row per region; a plain sum beside it means the whole table. */
function groupedInline(steps: Step[]): Step[] | undefined {
  const at = steps.findIndex((s) => s.op === "summarize" && Object.values(s.set).some((v) => BY.test(v.trim())));
  if (at < 0) return undefined;
  const step = steps[at] as Extract<Step, { op: "summarize" }>;
  const by = new Set(step.by ?? []);
  const grouped: Record<string, string> = {};
  const whole: Record<string, string> = {};
  for (const [name, source] of Object.entries(step.set)) {
    const m = BY.exec(source.trim());
    if (m) {
      by.add(m[2]);
      grouped[name] = m[1];
    } else whole[name] = source;
  }
  const rest: Record<string, string> = {};
  if (step.by?.length) Object.assign(grouped, whole);
  else
    for (const [name, source] of Object.entries(whole)) {
      const same = Object.entries(grouped).find(([, g]) => g === source);
      if (!same || !/^(sum|count)\(/.test(source)) return undefined;
      rest[name] = `sum(${same[0]})`;
    }
  for (const b of by) delete grouped[b];
  const next: Step[] = [{ ...step, by: [...by], set: grouped }];
  if (Object.keys(rest).length) next.push({ op: "derive", set: rest });
  return [...steps.slice(0, at), ...next, ...steps.slice(at + 1)];
}

/**
 * The biggest value of a group next to "some" name from the group is two
 * different rows glued together. The row that holds the value is what is meant.
 */
function wholeRow(steps: Step[], columns: string[]): Step[] | undefined {
  const at = steps.findIndex((s) => s.op === "summarize" && !!s.by?.length);
  if (at < 0) return undefined;
  const step = steps[at] as Extract<Step, { op: "summarize" }>;
  const entries = Object.entries(step.set);
  const peak = entries.filter(([, v]) => /^(max|min)\(\s*(?:num\()?\s*`?[\w ]+`?\s*\)?\s*\)$/i.test(v.trim()));
  if (peak.length !== 1 || entries.length < 2 || !columns.includes(peak[0][0])) return undefined;
  const others = entries.filter((e) => e !== peak[0]);
  if (!others.every(([name, v]) => columns.includes(name) && !/\b(sum|count|count_distinct|mean|median|list)\(/i.test(v))) return undefined;
  const [, way, value] = /^(max|min)\((.*)\)$/i.exec(peak[0][1].trim())!;
  return [
    ...steps.slice(0, at),
    { op: "sort", by: [`${value}${way.toLowerCase() === "max" ? " desc" : ""}`] },
    { op: "dedupe", by: step.by!, keep: "first" },
    ...steps.slice(at + 1),
  ];
}

/** Corrections that need no diagnosis: applied to every draft before it is checked. */
export function repairDraft(input: Recipe, ctx: RepairContext): Repaired {
  const notes: string[] = [];
  let recipe = input;
  const note = (next: Recipe, text: string) => {
    if (JSON.stringify(next) !== JSON.stringify(recipe)) {
      recipe = next;
      notes.push(text);
    }
  };
  const only = (keep: (s: Step, i: number) => boolean) => ({ ...recipe, steps: recipe.steps.filter(keep) });

  // An input nothing reads would still be asked for as a permission.
  const used = new Set([...recipe.steps.flatMap((s) => [s.from, "with" in s ? s.with : undefined]), ...recipe.outputs.map((o) => o.from)]);
  const firstColumns = columnsBefore(recipe, ctx.tables);
  if (recipe.inputs.length > 1) {
    const start = recipe.steps[0]?.from ?? (recipe.steps.length ? undefined : recipe.outputs[0].from) ?? recipe.inputs[0].slot;
    // The first input is the one drafts mean when they name no table; if only another one has the columns, start there.
    const wanted = neededColumns(recipe, firstColumns.before);
    const fits = (slot: string) => wanted.every((c) => ctx.tables[slot]?.columns.includes(c));
    const better = start === recipe.inputs[0].slot && !used.has(start) && !fits(start) ? recipe.inputs.filter((i) => !used.has(i.slot) && fits(i.slot)) : [];
    const first = better.length === 1 ? better[0].slot : start;
    const inputs = recipe.inputs.filter((i) => i.slot === first || used.has(i.slot));
    note({ ...recipe, inputs: [...inputs.filter((i) => i.slot === first), ...inputs.filter((i) => i.slot !== first)] }, "reads only the inputs it uses");
  }

  const inline = groupedInline(recipe.steps);
  if (inline) note({ ...recipe, steps: inline }, "grouped the rows as the total's wording says");
  const firstSummary = recipe.steps.findIndex((s) => s.op === "summarize" && !!s.by?.length);
  const row = firstSummary < 0 ? undefined : wholeRow(recipe.steps, columnsBefore(recipe, ctx.tables).before[firstSummary] ?? []);
  if (row) note({ ...recipe, steps: row }, "keeps the whole row that holds the highest or lowest value, instead of mixing rows");

  // Steps that restate the output: a join or derive naming an operation.
  const slots = new Set(recipe.inputs.map((i) => i.slot));
  const named = new Set(recipe.steps.flatMap((s, i) => [s.as, `step${i + 1}`].filter((x): x is string => !!x)));
  if (recipe.outputs.some((o) => o.kind === "action"))
    note(only((s) => !((s.op === "join" || s.op === "union") && !slots.has(s.with) && !named.has(s.with))), "dropped a step that joined with an operation");
  // The same step twice in a row does nothing the second time.
  if (!recipe.steps.some((s) => s.as || s.from)) note(only((s, i) => i === 0 || s.op === "derive" || s.op === "limit" || JSON.stringify(s) !== JSON.stringify(recipe.steps[i - 1])), "dropped a repeated step");

  note(mapExprs(recipe, ctx.tables, (x, cols) => quoteSpacedColumns(x, cols)), "quoted a column name that contains a space");
  note(mapExprs(recipe, ctx.tables, (x, cols, at) => (at === "arg" ? argument(x, cols) : x)), "turned a text template into the row's own values");
  note(mapExprs(recipe, ctx.tables, (x, cols, at) => (at === "step" ? fillLiterals(x, cols) : x)), "turned a text template into the row's own values");
  note(mapExprs(recipe, ctx.tables, (x) => patternReplace(x)), "read a replace() pattern as a pattern");

  const cells = new Map<string, Set<string>>();
  const valuesOf = (column: string) => {
    if (!cells.has(column)) {
      const set = new Set<string>();
      for (const t of Object.values(ctx.tables)) if (t.columns.includes(column)) for (const r of t.rows.slice(0, 5000)) if (typeof r[column] === "string") set.add(r[column] as string);
      cells.set(column, set);
    }
    return cells.get(column);
  };
  const derived = new Set(recipe.steps.flatMap((s) => (s.op === "derive" ? Object.keys(s.set) : [])));
  note(mapExprs(recipe, ctx.tables, (x) => foldCase(x, (c) => (derived.has(c) ? undefined : valuesOf(c)))), "compared text without regard to capitals, because the data mixes them");

  // Order and cuts nobody asked for.
  const orderMatters = (i: number) => recipe.steps.slice(i + 1).some((s) => s.op === "limit" || s.op === "dedupe" || (s.op === "summarize" && Object.values(s.set).some((x) => /\b(first|last|list)\s*\(/.test(x))));
  if (!ctx.intent.limited) note(only((s) => s.op !== "limit" || new RegExp(`(?<![\\d.-])${s.n}(?![\\d.-])`).test(ctx.request)), "dropped a row limit the request doesn't mention");
  if (!ctx.intent.ordered) note(only((s, i) => s.op !== "sort" || orderMatters(i)), "kept the original row order; the request doesn't ask for sorting");

  // Once per item.
  if (!ctx.intent.once) note(only((s) => s.op !== "unseen"), "dropped the memory of earlier runs; the request doesn't need it");
  const at = recipe.steps.findIndex((s) => s.op === "unseen");
  if (at >= 0) {
    const unseen = recipe.steps[at] as Extract<Step, { op: "unseen" }>;
    // Remembering before filtering would forget items that qualify later.
    let to = at;
    recipe.steps.forEach((s, i) => { if (i > at && (s.op === "filter" || s.op === "match") && !recipe.steps.slice(at + 1, i + 1).some((x) => x.op === "summarize" || x.op === "select" || x.op === "join" || x.from)) to = i; });
    if (to > at) {
      const steps = recipe.steps.filter((_, i) => i !== at);
      steps.splice(to, 0, unseen);
      note({ ...recipe, steps }, "remembers only items that passed the conditions, so one that qualifies later is not missed");
    }
    // A key shared by two records would silence the second one.
    const key = recordKey(ctx.tables[recipe.inputs[0].slot]);
    const i = recipe.steps.findIndex((s) => s.op === "unseen");
    const s = recipe.steps[i] as Extract<Step, { op: "unseen" }>;
    const perOther = /\bonce (?:per|for each|for every) (\w+)/i.exec(ctx.request)?.[1]?.toLowerCase().replace(/s$/, "");
    const cols = columnsBefore(recipe, ctx.tables).before[i];
    if (key && cols.includes(key) && !(s.by.length === 1 && s.by[0] === key) && !(perOther && s.by.some((b) => b.toLowerCase().includes(perOther))))
      note({ ...recipe, steps: recipe.steps.map((x, j) => (j === i ? { ...s, by: [printName(key)] } : x)) }, `remembers items by ${key}, which names exactly one record`);
  }

  // A column added only to compute something else is not part of the result.
  const { final } = columnsBefore(recipe, ctx.tables);
  const sourceColumns = new Set(Object.values(ctx.tables).flatMap((t) => t.columns));
  const lastSelect = lastWhere(recipe.steps, (s) => s.op === "select" || s.op === "summarize");
  const helpers = final.filter((c) => {
    if (sourceColumns.has(c) || mentions(ctx.request, c)) return false;
    const made = recipe.steps.findIndex((s) => s.op === "derive" && c in s.set);
    return made > lastSelect && recipe.steps.slice(made + 1).some((s) => readsOf(s).has(c));
  });
  if (helpers.length)
    note(
      { ...recipe, outputs: recipe.outputs.map((o) => (o.kind === "file" && !o.columns && !o.from && (o.shape === undefined || o.shape === "rows") && o.format !== "text" ? { ...o, columns: final.filter((c) => !helpers.includes(c)) } : o)) },
      `left the working column${helpers.length > 1 ? "s" : ""} ${helpers.join(", ")} out of the file`,
    );
  return { recipe, notes };
}

/** One correction for a compiler or run-time complaint, or undefined when it has several readings. */
export function repairFrom(recipe: Recipe, d: Diagnostic, tables: Record<string, Table>, intent?: TypedIntent): Repaired | undefined {
  const step = d.step !== undefined ? recipe.steps[d.step] : undefined;
  const { before, final } = columnsBefore(recipe, tables);
  const replace = (i: number, ...next: Step[]) => ({ ...recipe, steps: recipe.steps.flatMap((s, j) => (j === i ? next : [s])) });

  if (d.fix?.kind === "group-by") {
    const { step: i, column } = d.fix;
    return { recipe: { ...recipe, steps: recipe.steps.map((s, j) => (j === i && s.op === "summarize" ? { ...s, by: [...(s.by ?? []), column] } : s)) }, notes: [`step ${i + 1} now groups by ${column}, which the output needs`] };
  }
  const missing = /^(?:output uses )?unknown column "([^"]+)"/.exec(d.message)?.[1];
  if (d.code === "UNKNOWN_COLUMN" && missing) {
    const end = d.step ?? recipe.steps.length;
    // Selected away too early: the choice of columns belongs at the end.
    const i = lastWhere(recipe.steps, (s, j) => j < end && s.op === "select" && before[j].includes(missing) && !s.columns.includes(missing));
    if (i >= 0 && !recipe.steps.slice(i).some((s) => s.from || s.as) && !recipe.steps.slice(i + 1, end).some((s) => s.op === "summarize")) {
      const chosen = recipe.steps[i] as Extract<Step, { op: "select" }>;
      const rest = recipe.steps.filter((_, j) => j !== i);
      const fileNeeds = recipe.outputs.some((o) => o.kind === "file");
      const later = recipe.steps.slice(i + 1).some((s) => s.op === "select" || s.op === "summarize");
      const added = recipe.steps.slice(i + 1).flatMap((s) => (s.op === "derive" ? Object.keys(s.set).filter((c) => !chosen.columns.includes(c)) : []));
      const steps = fileNeeds && !later && d.step !== undefined ? [...rest, { op: "select" as const, columns: [...chosen.columns, ...added] }] : rest;
      return { recipe: { ...recipe, steps }, notes: [`kept ${missing} until it was used, then chose the columns`] };
    }
  }
  if (step?.op === "summarize") {
    // set: {"region": "region"} restates a group column, or names one that is missing from "by".
    const bare = Object.entries(step.set).filter(([, x]) => { const e = tryParse(x); return e?.k === "col" && before[d.step!].includes(e.path.join(".")); });
    if (bare.length && (d.code === "NOT_GROUPED" || d.code === "NAME") && Object.keys(step.set).length > bare.length) {
      const set = Object.fromEntries(Object.entries(step.set).filter(([k]) => !bare.some(([b]) => b === k)));
      const by = [...(step.by ?? [])];
      const derive: Record<string, string> = {};
      for (const [k, x] of bare) {
        const col = (tryParse(x) as Extract<Expr, { k: "col" }>).path.join(".");
        if (by.includes(col) && k === col) continue;
        if (k !== col) derive[k] = x;
        const j = by.indexOf(col);
        if (j >= 0) by[j] = k;
        else if (!by.includes(k)) by.push(k);
      }
      return { recipe: replace(d.step!, ...(Object.keys(derive).length ? [{ op: "derive" as const, set: derive, ...(step.from ? { from: step.from } : {}) }, { ...step, from: undefined, by, set }] : [{ ...step, by, set }]).map((s) => JSON.parse(JSON.stringify(s)) as Step)), notes: [`grouped by ${by.join(", ")}`] };
    }
  }
  // One value is not a list: "unnest" there only renames it.
  if (step?.op === "unnest" && /not a list|holds a single value|does not hold a list/.test(d.message)) {
    if (!step.into || step.into === step.column) return { recipe: replace(d.step!), notes: [`${step.column} already holds one value per row`] };
    return { recipe: replace(d.step!, { op: "derive", set: { [step.into]: printName(step.column) } }), notes: [`${step.column} already holds one value per row`] };
  }
  // "one object" written over many rows: a list.
  const wide = /^(.+) should hold one object, but there are (\d+) rows/.exec(d.message);
  if (wide && Number(wide[2]) > 1 && !intent?.limited) {
    const outputs = recipe.outputs.map((o) => {
      if (o.kind !== "file" || o.name !== wide[1]) return o;
      const cols = o.columns ?? final;
      const { shape: _shape, ...rest } = o;
      void _shape;
      return cols.length === 1 ? { ...o, shape: { values: cols[0] } } : rest;
    });
    return { recipe: { ...recipe, outputs }, notes: [`${wide[1]} holds a list, one entry per row`] };
  }
  return undefined;
}
