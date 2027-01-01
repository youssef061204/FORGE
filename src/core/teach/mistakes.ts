/**
 * When no rule explains a report, maybe the report has a slip in it: one cell
 * that breaks the rule every other cell follows. This looks for that cell.
 */
import { runPlan, compileRecipe } from "../recipe/engine";
import { encodeTable } from "../codec";
import type { Json } from "../table";
import { cellKey } from "./features";
import { learn, readReport, type Lesson, type TeachInput, type TeachReport } from "./learn";
import { schemasOf } from "./session";
import { beforeTotal, totalStep } from "./total";

export type Mistake = { row: number; column: string; /** what stands in the report */ says: Json; /** what the rule gives */ gives: Json; /** the rest of that line, to find it by */ line: Record<string, Json>; lesson: Lesson };

/** Beyond this, a "rule" is a coincidence dressed up, and nobody should be told they made a mistake because of it. */
const PLAIN = 4.2;
/** A rule dearer than this for each column is worth doubting. */
export const DOUBT = 3.2;
/** Past this it is a guess, and is shown as one. */
export const GUESS = 4.4;
export const perColumn = (l: Lesson, columns: number) => l.cost / (columns + 2);

export function findMistake(inputs: TeachInput[], report: TeachReport, o: { hint?: string; now?: string; budgetMs?: number; /** the cost of a rule that explains the report as it stands; a slip has to be a much simpler story */ than?: number; onProgress?: (done: number, all: number) => void } = {}): Mistake | undefined {
  const whole = readReport(report).table;
  const cut = report.format === "csv" || report.format === "tsv" ? beforeTotal(whole) : undefined;
  if (cut) {
    // Find the slip in the lines first; if they are all right, it must be in the total.
    const body: TeachReport = { ...report, text: encodeTable(cut.body, report.format) };
    const slip = findMistake(inputs, body, o);
    if (slip) return slip;
    const end = totalStep(whole);
    const row = whole.rows.length - 1;
    const lesson = end && "stuck" in end ? learn(inputs, body, { hint: o.hint, now: o.now, budgetMs: 4000, keep: 1 }).lessons[0] : undefined;
    return lesson && end && "stuck" in end && perColumn(lesson, whole.columns.length) < PLAIN ? { row, column: end.stuck, says: whole.rows[row][end.stuck] ?? null, gives: end.gives, line: whole.rows[row], lesson } : undefined;
  }
  const table = whole;
  const n = table.rows.length;
  if (n < 4 || report.format === "text") return undefined;
  const end = Date.now() + (o.budgetMs ?? 45_000);
  const schemas = schemasOf(inputs);
  // Which column is in trouble? Without it, the rest of the report makes sense.
  const suspects = table.columns
    .filter(() => table.columns.length > 1)
    .map((column) => {
      if (Date.now() > end) return { column, cost: Infinity };
      const columns = table.columns.filter((c) => c !== column);
      const rest = { columns, rows: table.rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? null]))) };
      const text = report.format === "json" ? JSON.stringify(rest.rows) : [columns.join("\t"), ...rest.rows.map((r) => columns.map((c) => String(r[c] ?? "").replace(/[\t\n]/g, " ")).join("\t"))].join("\n");
      const r = learn(inputs, { name: report.name, format: report.format === "json" ? "json" : "tsv", text }, { hint: o.hint, now: o.now, budgetMs: 2500, keep: 1 });
      return { column, cost: r.lessons.length ? perColumn(r.lessons[0], columns.length) : Infinity };
    })
    .filter((s) => s.cost < PLAIN)
    .sort((a, b) => a.cost - b.cost);
  const found: Mistake[] = [];
  const all = suspects.length * n;
  let done = 0;
  for (const s of suspects)
    for (let row = 0; row < n && Date.now() < end; row++) {
      o.onProgress?.(++done, all);
      const r = learn(inputs, report, { hint: o.hint, now: o.now, budgetMs: 1400, keep: 1, unsure: { row, column: s.column } });
      const lesson = r.lessons[0];
      if (!lesson || perColumn(lesson, table.columns.length) > PLAIN || lesson.cost > (o.than ?? Infinity) - 4) continue;
      try {
        const out = runPlan(compileRecipe(lesson.recipe, Object.fromEntries(lesson.recipe.inputs.map((i) => [i.slot, schemas[i.slot]])), { now: o.now }), Object.fromEntries(inputs.map((i) => [i.slot, i.table])), { now: o.now }).outputs[0];
        if (out.kind !== "file") continue;
        const others = table.columns.filter((c) => c !== s.column);
        const same = out.table.rows.filter((x) => others.every((c) => cellKey(x[c] ?? null) === cellKey(table.rows[row][c] ?? null)));
        const gives = (lesson.anyOrder ? same[0] : out.table.rows[row])?.[s.column] ?? null;
        if (cellKey(gives) === cellKey(table.rows[row][s.column] ?? null)) continue;
        found.push({ row, column: s.column, says: table.rows[row][s.column] ?? null, gives, line: table.rows[row], lesson });
      } catch {
        continue;
      }
    }
  found.sort((a, b) => a.lesson.cost - b.lesson.cost);
  // Two cells that could each be the odd one out: no way to say which.
  if (found.length > 1 && found[1].lesson.cost < found[0].lesson.cost + 1) return undefined;
  return found[0];
}
