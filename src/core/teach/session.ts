/** One lesson from start to finish: learn, ask, take the answer in, learn again. */
import { profileTable, schemaOf } from "../profile";
import type { InputSchemas } from "../recipe/engine";
import type { Table } from "../table";
import { agreeing, keyOfTable, nextQuestion, padded, smallQuestion, styleQuestion, type Question, type Settled } from "./ask";
import { hintFrom } from "./hint";
import { learn, readReport, type Lesson, type TeachInput, type TeachReport } from "./learn";

export type Session = {
  inputs: TeachInput[];
  report: TeachReport;
  hint?: string;
  now?: string;
  lessons: Lesson[];
  settled: Settled[];
  /** The files and report with every answered row added. */
  grown: { inputs: TeachInput[]; report: TeachReport };
  question?: Question;
  asked: number;
  /** columns whose way of writing figures has been settled */
  styled?: string[];
  ms: number;
};
export type Answer = { option: number } | { table: Table } | "none" | "skip";

const KEEP = 60;
export const schemasOf = (inputs: TeachInput[]): InputSchemas => Object.fromEntries(inputs.map((i) => [i.slot, schemaOf(profileTable(i.table))]));

export function begin(inputs: TeachInput[], report: TeachReport, o: { hint?: string; now?: string } = {}): Session {
  let r = learn(inputs, report, { ...o, keep: KEEP });
  // Nothing yet: a harder report is worth a longer look before giving up.
  if (!r.lessons.length) r = learn(inputs, report, { ...o, keep: KEEP, budgetMs: 24000 });
  const s: Session = { inputs, report, ...o, lessons: r.lessons, settled: [], grown: { inputs, report }, asked: 0, ms: r.ms };
  return { ...s, question: ask(s) };
}

/** Past this many rows, questions are about a handful of them. */
const LONG = 40;
const rule = (s: Session) => (s.inputs.some((i) => i.table.rows.length > LONG) ? smallQuestion : nextQuestion)(s.lessons, s.grown.inputs, schemasOf(s.inputs), { now: s.now, hint: hintFrom(s.hint ?? ""), seed: s.asked + 1 });

/** Columns of worked-out figures whose places are always full, without one that ends in a nought. */
function unsaid(s: Session): { column: string; places: number }[] {
  const best = s.lessons[0];
  if (!best || s.report.format === "json" || s.report.format === "text") return [];
  const t = readReport(s.report).table;
  const text = JSON.stringify(best.recipe.steps);
  const open = t.columns.flatMap((column) => {
    if (s.styled?.includes(column)) return [];
    const ps = t.rows.map((r) => String(r[column] ?? "")).filter(Boolean).map((v) => /^-?\d+\.(\d+)$/.exec(v)?.[1]);
    const made = best.recipe.steps.some((x) => (x.op === "derive" || x.op === "summarize") && column in x.set && !/^\w+$/.test(x.set[column]));
    return ps.length && made && ps.every((p) => p && p.length === ps[0]!.length && !p.endsWith("0")) && !text.includes(`fixed(num(${column})`) ? [{ column, places: ps[0]!.length }] : [];
  });
  // Money may be written one way and percentages another: one question each.
  return open.filter((d) => d.places === Math.max(...open.map((x) => x.places)));
}
/** Rules first; then, if nothing else is open, how to write the figures. */
function ask(s: Session): Question | undefined {
  const doubt = unsaid(s);
  // After a few questions about the rule, the way figures are written deserves one before patience runs out.
  const late = s.asked >= 3 && doubt.length ? styleQuestion(s.lessons[0], doubt, s.inputs, schemasOf(s.inputs), { now: s.now, seed: s.asked + 1 }) : undefined;
  if (late) return late;
  const q = rule(s);
  if (q) return q;
  return doubt.length ? styleQuestion(s.lessons[0], doubt, s.inputs, schemasOf(s.inputs), { now: s.now, seed: s.asked + 1 }) : undefined;
}

/** Takes one answer in. The answered row joins the example, so the search sees it too. */
export function answer(s: Session, a: Answer): Session {
  const q = s.question;
  if (!q) return s;
  const started = Date.now();
  if (q.style) {
    const full = a !== "none" && a !== "skip" && ("option" in a ? q.options[a.option].key === "full" : a.table.rows.some((r) => q.style!.some((c) => /\.\d*0$/.test(String(r[c] ?? "")))));
    const doubt = unsaid(s);
    const next: Session = { ...s, asked: s.asked + 1, styled: [...(s.styled ?? []), ...doubt.map((d) => d.column)], question: undefined, lessons: full ? s.lessons.map((l) => padded(l, doubt)) : s.lessons };
    return { ...next, question: ask(next) };
  }
  // "That can't happen here": no answer, so try another row.
  if (a === "skip") {
    const next = { ...s, asked: s.asked + 1, question: undefined };
    return { ...next, question: ask(next) };
  }
  const schemas = schemasOf(s.inputs);
  const table: Table | undefined = a === "none" ? undefined : "table" in a ? a.table : { columns: q.options[a.option].columns, rows: q.options[a.option].rows };
  const settled: Settled[] = s.settled.length ? [...s.settled] : [{ tables: Object.fromEntries(s.inputs.map((i) => [i.slot, i.table])), key: undefined }];
  let grown = s.grown;
  if (table) {
    const chosen = a !== "none" && "option" in a ? q.options[a.option].key : keyOfTable(table);
    settled.push({ tables: q.tables, key: chosen });
    if (!q.small) grown = { inputs: s.inputs.map((i) => ({ ...i, table: q.tables[i.slot] })), report: { ...s.report, table } };
  } else settled.push({ tables: q.tables, not: q.options.map((x) => x.key) });
  const kept = agreeing(s.lessons, settled, schemas, s.now);
  const original = { columns: readReport(s.report).table.columns };
  const fits = !table || original.columns.join("\u0001") === table.columns.join("\u0001") || readReport(s.report, true).table.columns.join("\u0001") === table.columns.join("\u0001");
  // The rules left over are enough, unless none is.
  const again = fits && (!q.small || !kept.length) ? learn(grown.inputs, grown.report, { hint: s.hint, now: s.now, keep: KEEP, settled, budgetMs: 3000, original: { inputs: s.inputs, report: s.report } }).lessons : [];
  const seen = new Set<string>();
  const lessons = [...again, ...kept].filter((l) => {
    const k = JSON.stringify(l.recipe);
    return seen.has(k) ? false : (seen.add(k), true);
  }).sort((x, y) => x.cost - y.cost).slice(0, KEEP);
  // An answer no rule can meet: keep what there was, and stop asking.
  if (!lessons.length) return { ...s, question: undefined, asked: s.asked + 1, ms: s.ms + Date.now() - started };
  const next: Session = { ...s, lessons, settled, grown, asked: s.asked + 1, question: undefined, ms: s.ms };
  next.question = ask(next);
  next.ms += Date.now() - started;
  return next;
}
