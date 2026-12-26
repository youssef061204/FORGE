/**
 * Small, deterministic attempts to break a draft. Each one changes the input
 * or the clock in a way whose effect is known in advance, and reports the
 * smallest example that shows the problem. None of them see an expected answer.
 */
import { parseExpr, walkExpr } from "../recipe/expr";
import { runPlan, type Plan } from "../recipe/engine";
import { resolveName, AGGREGATES } from "../recipe/functions";
import type { Counterexample } from "../events/types";
import type { Recipe } from "../recipe/schema";
import { withoutQuoted, type TypedIntent } from "../synth/intent";
import type { Json, Row } from "../table";
import { behave } from "./cluster";
import type { PropertyResult } from "./properties";
import type { Inputs } from "./variants";

const HOLE = /\$\{?[a-z_]\w*\}?|\{\{?\s*[a-z_][\w. ]*\s*\}?\}|<[a-z_][\w. ]*>|(?:^|\s):[a-z_]\w*:?(?=\s|$)/i;
const NOT_TEXT = new Set(["matches", "extract", "regex_replace", "replace", "split", "split_part", "contains", "icontains", "starts_with", "ends_with"]);

function literals(source: string): string[] {
  const out: string[] = [];
  try {
    const visit = (e: ReturnType<typeof parseExpr>): void => {
      if (e.k === "lit") {
        if (typeof e.v === "string") out.push(e.v);
      } else if (e.k === "call") {
        if (!NOT_TEXT.has(resolveName(e.fn))) e.args.forEach(visit);
      } else if (e.k === "list") e.items.forEach(visit);
      else if (e.k === "bin") [e.l, e.r].forEach(visit);
      else if (e.k === "neg" || e.k === "not") visit(e.arg);
    };
    visit(parseExpr(source));
  } catch {
    /* the compiler already reported it */
  }
  return out;
}
const readsColumn = (source: string) => {
  let yes = false;
  try {
    walkExpr(parseExpr(source), (e) => {
      if (e.k === "col" || (e.k === "call" && resolveName(e.fn) in AGGREGATES)) yes = true;
    });
  } catch {
    /* reported elsewhere */
  }
  return yes;
};

function expressionsOf(recipe: Recipe): string[] {
  const out: string[] = [];
  for (const s of recipe.steps) {
    if (s.op === "filter") out.push(s.where);
    if (s.op === "derive" || s.op === "summarize") out.push(...Object.values(s.set));
    if (s.op === "occurrences") out.push(s.until);
  }
  for (const o of recipe.outputs) if (o.kind === "action") out.push(...Object.values(o.args));
  return out;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** "15 March to 21 March 2027" names two dates, so using them is following the request. */
function writtenDates(request: string): Set<string> {
  const year = /\b(?:19|20)\d{2}\b/.exec(request)?.[0];
  const out = new Set<string>();
  const month = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
  const add = (d: string, m: string, y: string | undefined) => { const use = y ?? year; if (use) out.add(`${use}-${String(MONTHS.indexOf(m.toLowerCase()) + 1).padStart(2, "0")}-${d.padStart(2, "0")}`); };
  for (const m of request.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${month}\\b(?:,?\\s+(\\d{4}))?`, "gi"))) add(m[1], m[2], m[3]);
  for (const m of request.matchAll(new RegExp(`\\b${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "gi"))) add(m[2], m[1], m[3]);
  return out;
}

const shown = (r: Row): Row => Object.fromEntries(Object.entries(r).slice(0, 8));
const squash = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** The first output file, when the program runs. */
function base0(plan: Plan, inputs: Inputs, now: string): { columns: string[]; rows: Row[] } | undefined {
  try {
    const o = runPlan(plan, inputs, { now, workLimit: 2_000_000 }).outputs.find((x) => x.kind === "file");
    return o && o.kind === "file" ? o.table : undefined;
  } catch {
    return undefined;
  }
}

export function findCounterexamples(args: { request: string; intent: TypedIntent; recipe: Recipe; plan: Plan; inputs: Inputs; now: string }): (PropertyResult & { example?: Counterexample })[] {
  const { request, intent, recipe, plan, inputs, now } = args;
  const results: (PropertyResult & { example?: Counterexample })[] = [];
  const data = JSON.stringify(Object.values(inputs).map((t) => t.rows.slice(0, 500)));

  // A leftover placeholder would be sent to a person literally.
  for (const source of expressionsOf(recipe))
    for (const text of literals(source)) {
      const hole = HOLE.exec(text)?.[0].trim();
      if (hole && !data.includes(hole)) {
        const name = hole.replace(/[^\w. ]/g, "").trim();
        results.push({ name: "Every text is filled in", passed: false, fatal: true, detail: `"${text.slice(0, 60)}" still contains the placeholder ${hole}`, hint: `write the value as a column: concat('...', ${name || "column"}, '...')` });
      }
    }

  // One call per row must say something about its row.
  const last = recipe.steps.at(-1);
  const single = (last?.op === "summarize" && !last.by?.length) || (last?.op === "limit" && last.n === 1);
  for (const o of recipe.outputs) {
    if (o.kind !== "action" || single || recipe.steps.some((s) => s.op === "summarize" && !s.by?.length)) continue;
    const args2 = Object.entries(o.args);
    const quoted = args2.every(([, v]) => literals(v).every((t) => squash(request).includes(squash(t))));
    if (!args2.some(([, v]) => readsColumn(v)) && !quoted)
      results.push({ name: `Calls to ${o.op} depend on their row`, passed: false, fatal: true, detail: "every row would produce the same call", hint: `use the row's columns in the arguments, for example concat('...', ${Object.values(inputs)[0]?.columns.find((c) => /name|title|item/i.test(c)) ?? Object.values(inputs)[0]?.columns[0] ?? "column"})` });
  }

  // "Tomorrow" written as today's calendar would be wrong the day after.
  if (intent.clock)
    for (const source of expressionsOf(recipe))
      for (const text of literals(source)) {
        const date = /^\d{4}-\d{2}-\d{2}/.exec(text)?.[0];
        if (date && !request.includes(date) && !writtenDates(request).has(date))
          results.push({ name: "Follows the clock", passed: false, fatal: true, detail: `it uses the fixed date ${date}, so it would be wrong on any other day`, hint: "use today(), now(), days_until(x) or minutes_until(x) instead of a written date" });
      }

  // "Today" without a clock gives every day's rows.
  const day = /\b(today|tomorrow|yesterday)\b/i.exec(withoutQuoted(request))?.[1].toLowerCase();
  if (day && !/\b(?:today|now|days_until|minutes_until|current_date|current_time(?:stamp)?)\(/.test(expressionsOf(recipe).join("\n")) && !results.some((r) => r.name === "Follows the clock"))
    results.push({ name: "Follows the clock", passed: false, fatal: true, detail: `the request says "${day}", but the program never looks at the date`, hint: `keep only the rows of ${day}, for example date(<column>) == ${day === "today" ? "today()" : `add_days(today(), ${day === "tomorrow" ? 1 : -1})`}` });

  // A second look at the same data must stay quiet.
  if (intent.once && recipe.outputs.some((o) => o.kind === "action")) {
    try {
      const first = runPlan(plan, inputs, { now, workLimit: 2_000_000 });
      const seen = Object.fromEntries(Object.entries(first.fresh).map(([k, v]) => [Number(k), [...v]]));
      const calls = first.outputs.flatMap((o) => (o.kind === "action" ? o.calls : []));
      const again = runPlan(plan, inputs, { now, seen, workLimit: 2_000_000 }).outputs.flatMap((o) => (o.kind === "action" ? o.calls : []));
      if (calls.length)
        results.push(
          again.length
            ? { name: "Acts once per item", passed: false, fatal: true, detail: `run again on the same data, it would repeat ${again.length} of ${calls.length} calls`, hint: `add {"op":"unseen","by":["<the column that identifies one item>"]} after the filters` }
            : { name: "Acts once per item", passed: true, fatal: false, detail: `a second run on the same data makes no calls` },
        );
    } catch {
      /* the run itself is reported by its own check */
    }
  }

  // Wording the request spells out, such as '<name> is low', is an exact format.
  const templates = [...request.matchAll(/(['"\u2018\u201c])([^'"\u2018\u2019\u201c\u201d]*<[a-z_][\w ]*>[^'"\u2018\u2019\u201c\u201d]*)['"\u2019\u201d]/gi)].map((m) => m[2]);
  if (templates.length && recipe.outputs.some((o) => o.kind === "action")) {
    try {
      const calls = runPlan(plan, inputs, { now, workLimit: 2_000_000 }).outputs.flatMap((o) => (o.kind === "action" ? o.calls : []));
      const cells = new Set(Object.values(inputs).flatMap((t) => t.rows.flatMap((r) => Object.values(r).map((v) => String(v)))));
      const columns = Object.values(inputs).flatMap((t) => t.columns);
      for (const template of templates) {
        const names = [...template.matchAll(/<([^>]+)>/g)].map((m) => m[1]);
        const shape = new RegExp(`^${template.split(/<[^>]+>/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.+?)")}$`);
        const wrong = calls.find((c) => {
          const texts = Object.values(c.args).filter((v): v is string => typeof v === "string");
          return !texts.some((t) => {
            const m = shape.exec(t);
            return !!m && names.every((n, i) => !columns.includes(n) || cells.has(m[i + 1]));
          });
        });
        if (wrong) {
          const parts = template.split(/(<[^>]+>)/).filter(Boolean).map((p) => (/^<.+>$/.test(p) ? p.slice(1, -1) : `'${p.replace(/'/g, "\\'")}'`));
          results.push({ name: "Uses the wording asked for", passed: false, fatal: true, detail: `the request asks for "${template}", but a call says ${JSON.stringify(Object.values(wrong.args)[0] ?? "").slice(0, 80)}`, hint: `write concat(${parts.join(", ")})` });
        }
      }
    } catch {
      /* the run itself is reported by its own check */
    }
  }

  // Splitting a value into parts must not lose any of it.
  if (/\bsplit\b/i.test(request)) {
    const file = base0(plan, inputs, now);
    for (const t of Object.values(inputs))
      for (const c of t.columns) {
        if (!file || file.columns.includes(c) || file.rows.length !== t.rows.length) continue;
        const words = (v: unknown) => String(v ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
        const share = t.rows.filter((r, i) => words(r[c]).length > 1 && words(r[c]).some((w) => Object.values(file.rows[i]).flatMap(words).includes(w))).length;
        if (share < t.rows.length / 2) continue;
        const i = t.rows.findIndex((r, j) => words(r[c]).some((w) => !Object.values(file.rows[j]).flatMap(words).includes(w)));
        if (i >= 0)
          results.push({
            name: `Splitting ${c} keeps every word`,
            passed: false,
            fatal: false,
            detail: `${JSON.stringify(t.rows[i][c])} becomes ${JSON.stringify(Object.values(file.rows[i]))}`,
            hint: "the parts together must hold the whole value; everything before the final word is trim(regex_replace(x, '[^ ]+$', ''))",
            example: { change: "a longer value", before: shown(t.rows[i]), after: shown(file.rows[i]), outcome: "part of the value is lost" },
          });
      }
  }

  // A column the request names must matter to the result.
  const base = behave(plan, inputs, now);
  if (base.outputs) {
    const text = ` ${request.toLowerCase()} `;
    for (const [slot, t] of Object.entries(inputs)) {
      if (t.rows.length < 2 || !recipe.inputs.some((i) => i.slot === slot)) continue;
      for (const c of t.columns) {
        // Only names distinctive enough to be a reference to the column.
        if (c.length < 4 || !new RegExp(`[^\\w.-]${c.toLowerCase().replace(/[^\w]/g, ".")}[^\\w.-]`).test(text)) continue;
        const values = t.rows.map((r) => r[c] ?? null);
        if (new Set(values.map((v) => JSON.stringify(v))).size < 2 || values.some((v) => v !== null && typeof v === "object")) continue;
        let example: Counterexample | undefined;
        let moved = false;
        for (let i = 0; i < Math.min(t.rows.length, 12) && !moved; i++) {
          for (const v of new Set(values)) {
            if (v === values[i]) continue;
            const after = { ...t.rows[i], [c]: v as Json };
            const changed: Inputs = { ...inputs, [slot]: { columns: t.columns, rows: t.rows.map((r, j) => (j === i ? after : r)) } };
            example ??= { change: `${c}: ${JSON.stringify(values[i])} → ${JSON.stringify(v)}`, before: shown(t.rows[i]), after: shown(after), outcome: "the result stays the same" };
            if (behave(plan, changed, now).outcome !== base.outcome) {
              moved = true;
              break;
            }
          }
        }
        results.push(
          moved
            ? { name: `Uses ${c}`, passed: true, fatal: false }
            : { name: `Uses ${c}`, passed: false, fatal: false, detail: `the request mentions ${c}, but changing it never changes the result (${example?.change ?? ""})`, hint: `the result has to depend on the column ${c}`, example },
        );
      }
    }
  }
  return results;
}
