/**
 * Habits from other languages. A small model knows what it wants and writes it
 * as SQL or pandas would: date_trunc('week', day), split(x, '@')[1],
 * "a - b as short". Each has one exact equivalent in the recipe language, so
 * the host translates it instead of rejecting the draft. Runs before the other
 * repairs; the translated program is what gets checked and shown.
 */
import { printName, quoteText, walkExpr, type Expr } from "../recipe/expr";
import { resolveName, SCALARS } from "../recipe/functions";
import type { Recipe, Step } from "../recipe/schema";
import type { Json, Table } from "../table";
import { columnsBefore, escapeRe, mapExprs, tryParse, type Repaired } from "./repair";

type Edit = { s: number; e: number; text: string };
const edit = (source: string, edits: Edit[]) => edits.sort((a, b) => b.s - a.s).reduce((t, x) => t.slice(0, x.s) + x.text + t.slice(x.e), source);
const TRUNC: Record<string, string> = { day: "date", week: "week_start", month: "month_key" };

/** split(from, '@')[1] counts from 0; split_part counts from 1. */
const indexed = (source: string) => source.replace(/\bsplit\(([^()]*)\)\s*\[\s*(\d)\s*\]/g, (_, args: string, n: string) => `split_part(${args}, ${Number(n) + 1})`);

function calls(source: string, hasTimes: (c: string) => boolean): string {
  let text = indexed(source);
  // Innermost first; each pass changes the source, so parse again.
  for (let round = 0; round < 8; round++) {
    const root = tryParse(text);
    if (!root) return text;
    const at = (e: Expr) => text.slice(e.s, e.e);
    let next: Edit | undefined;
    walkExpr(root, (e) => {
      if (next) return;
      if (e.k === "call") {
        const fn = e.fn.toLowerCase();
        const [a, b] = e.args;
        if (/^(?:rank|dense_rank)$/.test(fn) && !e.args.length) next = { s: e.s, e: e.e, text: "row_number()" };
        else if (/^(?:add_?hours|plus_hours|hours_add)$/.test(fn) && e.args.length === 2) next = { s: e.s, e: e.e, text: `add_minutes(${at(a)}, num(${at(b)}) * 60)` };
        else if (/^(?:date_?trunc|trunc_?date)$/.test(fn) && e.args.length >= 2) {
          const [unit, x] = a.k === "lit" ? [a, b] : [b, a];
          const to = unit.k === "lit" ? TRUNC[String(unit.v).toLowerCase()] : undefined;
          if (to) next = { s: e.s, e: e.e, text: `${to}(${at(x)})` };
        } else if (/^(?:date_?parse|parse_?date(?:time)?|str_?to_?date|strptime|to_?(?:date)?time(?:stamp)?)$/.test(fn) && e.args.length >= 1 && !(resolveName(fn) in SCALARS)) next = { s: e.s, e: e.e, text: at(a) };
      }
      // Whole days times 24 loses the hours.
      if (e.k === "bin" && e.op === "*" && e.r.k === "lit" && e.r.v === 24 && e.l.k === "call" && resolveName(e.l.fn) === "days_between" && e.l.args.length === 2) {
        const cols = e.l.args.map((x) => (x.k === "col" ? x.path.join(".") : ""));
        if (cols.every((c) => c && hasTimes(c))) next = { s: e.s, e: e.e, text: `hours_between(${at(e.l.args[0])}, ${at(e.l.args[1])})` };
      }
      if (e.k === "bin" && e.op === "+" && at(e.l) === at(e.r) && /^hours_between\(/.test(at(e.l))) next = { s: e.s, e: e.e, text: at(e.l) };
    });
    if (!next) return text;
    const changed = edit(text, [next]);
    if (changed === text) return text;
    text = changed;
  }
  return text;
}

const AS = /^(.+?)\s+as\s+`?([A-Za-z_]\w*)`?$/i;
const COMPUTED = /[(+*/-]/;

/** A calculation written where a column name belongs is a derive step. */
function columnLists(recipe: Recipe, tables: Record<string, Table>, request: string, numeric: (c: string) => boolean): Recipe {
  const { before, final } = columnsBefore(recipe, tables);
  const names = new Map<string, string>();
  const wanted = new Set(recipe.steps.flatMap((s) => (s.op === "select" ? s.columns : [])).concat(recipe.outputs.flatMap((o) => (o.kind === "file" ? (o.columns ?? []) : []))));
  /** The name for an entry, and the step that makes it. */
  const read = (entry: string, have: string[]): { name: string; source?: string } => {
    if (have.includes(entry)) return { name: entry };
    if (names.has(entry)) return { name: names.get(entry)! };
    const as = AS.exec(entry);
    const source = as?.[1] ?? entry;
    if (!as && !COMPUTED.test(entry)) return { name: entry };
    const parsed = tryParse(source);
    if (!parsed || (!as && parsed.k !== "call")) return { name: entry };
    let ok = true;
    const texts: Edit[] = [];
    walkExpr(parsed, (e) => { if (e.k === "col" && !have.includes(e.path[0])) ok = false; });
    if (!ok) return { name: entry };
    // Cells of a CSV are text; arithmetic on them means their numbers.
    if (parsed.k === "bin" && /^[-+*/]$/.test(parsed.op)) walkExpr(parsed, (e) => { if (e.k === "col" && numeric(e.path.join("."))) texts.push({ s: e.s, e: e.e, text: `num(${source.slice(e.s, e.e)})` }); });
    const free = [...wanted].filter((c) => !have.includes(c) && !COMPUTED.test(c) && !AS.test(c) && new RegExp(`\\b${escapeRe(c)}\\b`, "i").test(request));
    const name = as?.[2] ?? (free.length ? free.find((c) => !recipe.steps.some((s) => (s.op === "derive" || s.op === "summarize") && c in s.set)) : undefined) ?? "group";
    names.set(entry, name);
    return { name, source: edit(source, texts) };
  };
  const list = (entries: string[], have: string[], made: Record<string, string>) => entries.map((x) => { const r = read(x, have); if (r.source && r.source !== printName(r.name)) made[r.name] = r.source; return r.name; });
  const steps: Step[] = [];
  recipe.steps.forEach((s, i) => {
    const made: Record<string, string> = {};
    let next: Step = s;
    if (s.op === "select") next = { ...s, columns: [...new Set(list(s.columns, before[i], made))] };
    else if (s.op === "summarize" && s.by) next = { ...s, by: list(s.by, before[i], made) };
    else if (s.op === "sort") next = { ...s, by: s.by.map((b) => { const m = /^(.*?)(\s+(?:asc|desc)\w*)?$/i.exec(b.trim())!; const n = names.get(m[1]); return n ? printName(n) + (m[2] ?? "") : b; }) };
    if (Object.keys(made).length) steps.push({ op: "derive", set: made, ...(s.from ? { from: s.from } : {}) });
    steps.push(Object.keys(made).length && s.from ? ({ ...next, from: undefined } as Step) : next);
  });
  const outputs = recipe.outputs.map((o) => {
    if (o.kind !== "file" || !o.columns || o.from) return o;
    const made: Record<string, string> = {};
    const columns = list(o.columns, final, made);
    if (Object.keys(made).length) steps.push({ op: "derive", set: made });
    return { ...o, columns };
  });
  return names.size ? (JSON.parse(JSON.stringify({ ...recipe, steps, outputs })) as Recipe) : recipe;
}

const IN_TABLE = /(?:\s+and\s+)?`?([A-Za-z_]\w*)`?\s+in\s*\(\s*select\s+`?([A-Za-z_]\w*)`?\s+from\s+`?([A-Za-z_]\w*)(?:\.\w+)?`?\s*\)(?:\s+and\s+)?/i;
/** location in (select room from rooms) is a join on location = room. */
function inTable(recipe: Recipe, tables: Record<string, Table>): Recipe {
  const at = recipe.steps.findIndex((s) => s.op === "filter" && IN_TABLE.test(s.where));
  const step = recipe.steps[at];
  if (step?.op !== "filter") return recipe;
  const [all, col, other, slot] = IN_TABLE.exec(step.where)!;
  if (!recipe.inputs.some((i) => i.slot === slot) || !tables[slot]?.columns.includes(other)) return recipe;
  const both = /^\s+and/i.test(all) && /and\s+$/i.test(all);
  const where = step.where.replace(IN_TABLE, both ? " and " : "").trim();
  const rest = JSON.stringify([recipe.steps.slice(at + 1), recipe.outputs]);
  const uses = tables[slot].columns.some((c) => c !== other && new RegExp(`"[^"]*\\b${escapeRe(c)}\\b`).test(rest));
  const join: Step = { op: "join", with: slot, on: { [col]: other }, kind: uses ? "inner" : "semi" };
  return { ...recipe, steps: [...recipe.steps.slice(0, at), ...(where ? [{ ...step, where }] : []), join, ...recipe.steps.slice(at + 1).filter((s) => !(s.op === "join" && s.with === slot))] };
}

/** join on "email" when the other table calls it "from": the column holding the same values. */
function joinColumns(recipe: Recipe, tables: Record<string, Table>): Recipe {
  const { before } = columnsBefore(recipe, tables);
  const values = (t: Table, c: string) => new Set(t.rows.map((r) => r[c]).filter((v): v is Json => v !== null && v !== undefined && v !== "").map(String));
  const steps = recipe.steps.map((s, i): Step => {
    if (s.op !== "join" || !Array.isArray(s.on) || s.on.length !== 1 || !tables[s.with]) return s;
    const [key] = s.on;
    const right = tables[s.with];
    const left = Object.values(tables).find((t) => t !== right && before[i].every((c) => t.columns.includes(c)));
    if (!left) return s;
    const inLeft = before[i].includes(key), inRight = right.columns.includes(key);
    if (inLeft === inRight) return s;
    const [from, to] = inLeft ? [left, right] : [right, left];
    const mine = values(from, key);
    const shared = (inLeft ? right.columns : before[i]).map((c) => [c, [...values(to, c)].filter((v) => mine.has(v)).length] as const).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    if (!shared.length || shared[1]?.[1] === shared[0][1]) return s;
    return { ...s, on: inLeft ? { [key]: shared[0][0] } : { [shared[0][0]]: key } };
  });
  return { ...recipe, steps };
}

const ONE_GROUP = /\\.|\[(?:\\.|[^\]])*\]|\((?!\?)/g;
/** "Total (\d+)" followed by a column nobody made: the part in brackets is that column. */
function nameGroup(recipe: Recipe, tables: Record<string, Table>): Recipe {
  const at = recipe.steps.findIndex((s) => s.op === "match" && [...s.pattern.matchAll(ONE_GROUP)].filter((m) => m[0] === "(").length === 1);
  const step = recipe.steps[at];
  if (step?.op !== "match" || step.as || recipe.steps.some((s) => s.op === "join" || s.op === "union" || s.from)) return recipe;
  const groups = [...step.pattern.matchAll(ONE_GROUP)].filter((m) => m[0] === "(");
  if (groups.length !== 1) return recipe;
  const { before, final } = columnsBefore(recipe, tables);
  const missing = new Set<string>();
  // A derive that only cleans "$1" up is the same column again.
  const cleaned = recipe.steps.findIndex((s, i) => i > at && s.op === "derive" && Object.values(s.set).some((v) => /\$1\b/.test(v)));
  const clean = recipe.steps[cleaned];
  if (clean?.op === "derive" && Object.keys(clean.set).length === 1) missing.add(Object.keys(clean.set)[0]);
  else {
    recipe.steps.forEach((s, i) => { if (i > at) for (const c of s.op === "select" ? s.columns : s.op === "summarize" ? (s.by ?? []) : []) if (/^[A-Za-z_]\w*$/.test(c) && !before[i].includes(c)) missing.add(c); });
    for (const o of recipe.outputs) if (o.kind === "file") for (const c of [...(o.columns ?? []), ...(typeof o.shape === "object" ? ("map" in o.shape ? [o.shape.map.key, ...(o.shape.map.value !== undefined ? [o.shape.map.value] : [])] : [o.shape.values]) : [])]) if (/^[A-Za-z_]\w*$/.test(c) && !final.includes(c)) missing.add(c);
  }
  if (missing.size !== 1) return recipe;
  const g = groups[0].index;
  const pattern = `${step.pattern.slice(0, g)}(?<${[...missing][0]}>${step.pattern.slice(g + 1)}`;
  return { ...recipe, steps: recipe.steps.flatMap((s, i) => (i === at ? [{ ...step, pattern }] : i === cleaned ? [] : [s])) };
}

/** math: mean(score), art: mean(score) where math and art are values of subject: each takes its own rows. */
function pivot(recipe: Recipe, tables: Record<string, Table>): Recipe {
  const t = tables[recipe.inputs[0]?.slot];
  const at = recipe.steps.findIndex((s) => s.op === "summarize" && !!s.by?.length && Object.keys(s.set).length >= 2);
  const step = recipe.steps[at];
  if (!t || step?.op !== "summarize") return recipe;
  const entries = Object.entries(step.set);
  if (new Set(entries.map(([, v]) => v)).size !== 1) return recipe;
  const { before } = columnsBefore(recipe, tables);
  const cell = (c: string, name: string) => t.rows.map((r) => r[c]).find((v) => typeof v === "string" && v.trim().toLowerCase().replace(/[\s-]+/g, "_") === name.toLowerCase()) as string | undefined;
  const column = before[at].find((c) => t.columns.includes(c) && !step.by!.includes(c) && entries.every(([k]) => cell(c, k) !== undefined));
  if (!column) return recipe;
  const set = Object.fromEntries(entries.map(([k, v]) => {
    const root = tryParse(v);
    const edits: Edit[] = [];
    if (root) walkExpr(root, (e) => { if (e.k === "call" && ["sum", "mean", "min", "max", "median"].includes(resolveName(e.fn)) && e.args.length === 1) edits.push({ s: e.args[0].s, e: e.args[0].e, text: `if(${printName(column)} == ${quoteText(cell(column, k)!)}, ${v.slice(e.args[0].s, e.args[0].e)}, null)` }); });
    return [k, edits.length === 1 ? edit(v, edits) : v];
  }));
  return { ...recipe, steps: recipe.steps.map((s, i) => (i === at ? { ...step, set } : s)) };
}

/** An overlap within "the same room" compares rooms only when the request says so. */
function overlapNames(recipe: Recipe, request: string, tables: Record<string, Table>): Recipe {
  const { before } = columnsBefore(recipe, tables);
  const at = recipe.steps.findIndex((s) => s.op === "overlaps");
  const step = recipe.steps[at];
  if (step?.op !== "overlaps") return recipe;
  const by = step.by?.filter((b) => new RegExp(`\\b(?:same|per|each|every|by|for|in one|within a)\\s+(?:the\\s+)?${escapeRe(b.replace(/`/g, "").replace(/_/g, " "))}`, "i").test(request));
  const { by: _by, ...bare } = step;
  void _by;
  const next: Step = by?.length ? { ...step, by } : bare;
  let steps = recipe.steps.map((s, i) => (i === at ? next : s));
  const after = steps[at + 1];
  // "first" and "second" are the two sides of a pair.
  if (step.pairs && after?.op === "select" && after.columns.join() === "first,second" && !before[at].includes("first")) {
    const label = before[at].find((c) => /^(?:title|name|label|subject)$/i.test(c));
    if (label) steps = [...steps.slice(0, at + 1), { op: "select", columns: [label, `other_${label}`] }, { op: "rename", map: { [label]: "first", [`other_${label}`]: "second" } }, ...steps.slice(at + 2)];
  }
  return { ...recipe, steps };
}

/** contains(subject, 'urgent') when the mail says URGENT: a search ignores case unless the request quotes the exact text. */
function searchAnyCase(source: string, request: string, cells: (c: string) => Json[]): string {
  const root = tryParse(source);
  if (!root || /\bcase[- ]sensitive|\bexact(?:ly)?\b/i.test(request)) return source;
  const edits: Edit[] = [];
  walkExpr(root, (e) => {
    if (e.k !== "call" || resolveName(e.fn) !== "contains" || e.args.length !== 2) return;
    const [col, lit] = e.args;
    if (col.k !== "col" || lit.k !== "lit" || typeof lit.v !== "string" || !lit.v.trim()) return;
    const text = lit.v;
    if (new RegExp(`['"\u2018\u201c]${escapeRe(text)}['"\u2019\u201d]`).test(request)) return;
    if (cells(col.path.join(".")).some((v) => typeof v === "string" && !v.includes(text) && v.toLowerCase().includes(text.toLowerCase())))
      edits.push({ s: e.s, e: e.e, text: `icontains(${source.slice(col.s, col.e)}, ${quoteText(text)})` });
  });
  return edit(source, edits);
}

/** A pattern that is only a word is a search for that word. */
function wordPattern(recipe: Recipe): Recipe {
  return { ...recipe, steps: recipe.steps.map((s, i): Step => {
    const word = s.op === "match" && !s.as && !s.from && s.keep !== "all" ? /^(?:\^?\.\*)?([\p{L}\p{N}][\p{L}\p{N} _-]*)(?:\.\*\$?)?$/u.exec(s.pattern)?.[1] : undefined;
    if (s.op !== "match" || !word || /\$1\b|\bmatch\b/.test(JSON.stringify([recipe.steps.slice(i + 1).map((x) => ({ ...x, op: undefined })), recipe.outputs]))) return s;
    return { op: "filter", where: `contains(${printName(s.column)}, ${quoteText(word)})` };
  }) };
}

/** "open or waiting tickets opened before X" written as a or b and c: the date applies to both. */
function eitherAnd(source: string, request: string): string {
  const root = tryParse(source);
  if (!root) return source;
  const value = (e: Expr) => (e.k === "bin" && e.op === "==" && e.l.k === "col" && e.r.k === "lit" && typeof e.r.v === "string" ? { column: e.l.path.join("."), text: e.r.v } : undefined);
  const edits: Edit[] = [];
  walkExpr(root, (e) => {
    if (edits.length || e.k !== "bin" || e.op !== "or" || e.r.k !== "bin" || e.r.op !== "and" || source.slice(e.l.e, e.r.s).includes("(")) return;
    let first: Expr = e.r;
    while (first.k === "bin" && first.op === "and") first = first.l;
    const either: Expr[] = [];
    const spread = (x: Expr): void => { if (x.k === "bin" && x.op === "or") { spread(x.l); spread(x.r); } else either.push(x); };
    spread(e.l);
    const values = [...either, first].map(value);
    if (values.some((v) => !v || v.column !== values[0]!.column)) return;
    const [a, b] = values.slice(-2).map((v) => escapeRe(v!.text));
    if (new RegExp(`\\b(?:${a}\\s+or\\s+${b}|${b}\\s+or\\s+${a})\\b`, "i").test(request)) edits.push({ s: e.l.s, e: e.l.s, text: "(" }, { s: first.e, e: first.e, text: ")" });
  });
  return edit(source, edits);
}

/** (?<path>.+) (?<message>.+) puts most of the message in the path: these are one word each. */
const ONE_WORD = /\(\?<((?:\w+_)?(?:path|url|uri|ip|host|email|level|method|status|code))>\.[*+]\??\)/gi;
function oneWord(pattern: string, cells: Json[]): string {
  const next = pattern.replace(ONE_WORD, "(?<$1>\\S+)");
  if (next === pattern) return pattern;
  try {
    const [old, now] = [new RegExp(pattern), new RegExp(next)];
    // Only when it loses no line that matched before.
    const hit = cells.filter((c) => old.test(String(c)));
    return hit.length && hit.every((c) => now.test(String(c))) ? next : pattern;
  } catch {
    return pattern;
  }
}

export function repairIdioms(input: Recipe, ctx: { request: string; tables: Record<string, Table> }): Repaired {
  const { tables, request } = ctx;
  const notes: string[] = [];
  let recipe = input;
  const note = (next: Recipe, text: string) => {
    if (JSON.stringify(next) !== JSON.stringify(recipe)) {
      recipe = next;
      notes.push(text);
    }
  };
  const cells = (c: string) => Object.values(tables).filter((t) => t.columns.includes(c)).flatMap((t) => t.rows.slice(0, 500).map((r) => r[c])).filter((v) => v !== null && v !== undefined && v !== "");
  const every = (c: string, r: RegExp) => { const v = cells(c); return v.length > 0 && v.every((x) => r.test(String(x))); };
  const numeric = (c: string) => every(c, /^-?\d+(?:\.\d+)?$/);
  const hasTimes = (c: string) => every(c, /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/);

  // A name given to a step that nothing refers to.
  const referred = new Set([...recipe.steps.flatMap((s) => [s.from, "with" in s ? s.with : undefined]), ...recipe.outputs.map((o) => (o.kind === "view" ? undefined : o.from))]);
  recipe = { ...recipe, steps: recipe.steps.map((s) => { if (!s.as || referred.has(s.as) || (s.op === "match" && !/\(\?</.test(s.pattern))) return s; const { as: _as, ...rest } = s; void _as; return rest as Step; }) };
  note(inTable(recipe, tables), "looked the value up in the other table");
  note(mapExprs(recipe, tables, (x) => calls(x, hasTimes)), "translated a function from another language");
  const listed = columnLists(recipe, tables, request, numeric);
  note(mapExprs(listed, tables, (x) => calls(x, hasTimes)), "worked out a column that was written as a calculation");
  // A copy of a column under its own name.
  note({ ...recipe, steps: recipe.steps.flatMap((s): Step[] => {
    if (s.op !== "derive") return [s];
    const set = Object.fromEntries(Object.entries(s.set).filter(([k, v]) => v.trim() !== k));
    return Object.keys(set).length ? [{ ...s, set }] : s.as ? [s] : [];
  }) }, "dropped a column that only copied itself");
  note(nameGroup(recipe, tables), "named the part of the text the pattern finds");
  // (?<key>.*)\s*= keeps the spaces before the equals sign in the key.
  note({ ...recipe, steps: recipe.steps.map((s) => (s.op === "match" ? { ...s, pattern: s.pattern.replace(/\.([*+])\)(?=\\s\*)/g, ".$1?)") } : s)) }, "left the spaces around a value out of it");
  note({ ...recipe, steps: recipe.steps.map((s) => (s.op === "match" ? { ...s, pattern: oneWord(s.pattern, cells(s.column)) } : s)) }, "kept a one-word value to one word");
  note(wordPattern(recipe), "read a one-word pattern as a search for the word");
  note(mapExprs(recipe, tables, (x) => searchAnyCase(x, request, cells)), "searched without regard to upper and lower case");
  note(mapExprs(recipe, tables, (x) => eitherAnd(x, request)), "applied the other conditions to both choices");
  note(joinColumns(recipe, tables), "joined on the column that holds the same values");
  note(pivot(recipe, tables), "gave each column the rows it is named after");
  note(overlapNames(recipe, request, tables), "compares every event, as the request says");
  // id holds 1, 2, 10: sort them as numbers.
  const sources = new Set(Object.values(tables).flatMap((t) => t.columns));
  note({ ...recipe, steps: recipe.steps.map((s) => (s.op !== "sort" ? s : { ...s, by: s.by.map((b) => { const m = /^(-?)`?([\w ]+?)`?(\s+(?:asc|desc)\w*)?$/i.exec(b.trim()); return m && sources.has(m[2]) && numeric(m[2]) && cells(m[2]).some((v) => typeof v === "string") ? `${m[1]}num(${printName(m[2])})${m[3] ?? ""}` : b; }) })) }, "sorts numbers as numbers");
  return { recipe, notes };
}
