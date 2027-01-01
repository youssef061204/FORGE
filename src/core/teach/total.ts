/** The line many reports end with: a total, under the columns that can be added up. */
import { printName, quoteText } from "../recipe/expr";
import type { Step } from "../recipe/schema";
import { roundTo } from "../recipe/functions";
import type { Table } from "../table";
import { cellKey } from "./features";

const LABEL = /^\s*(?:grand |sub-?)?\s*(?:totals?|sum|all|overall|altogether)\b/i;

/** The report without its total line, if it has one. */
export function beforeTotal(t: Table): { body: Table; label: string } | undefined {
  const last = t.rows.at(-1);
  if (!last || t.rows.length < 3 || t.columns.length < 2) return undefined;
  const words = t.columns.filter((c) => cellKey(last[c] ?? null) !== "" && !cellKey(last[c] ?? null).startsWith("#"));
  const sums = t.columns.filter((c) => cellKey(last[c] ?? null).startsWith("#"));
  if (words.length !== 1 || !sums.length || !LABEL.test(String(last[words[0]])) || t.rows.slice(0, -1).some((r) => LABEL.test(String(r[words[0]] ?? "")))) return undefined;
  return { body: { columns: t.columns, rows: t.rows.slice(0, -1) }, label: words[0] };
}

/** The step that works the line out from the lines above it, or the first column where that can't be done. */
export function totalStep(t: Table): { step: Step; /** columns whose total was added up before the figures were rounded */ rough: { column: string; places: number }[] } | { stuck: string; gives: number } | undefined {
  const cut = beforeTotal(t);
  if (!cut) return undefined;
  const last = t.rows.at(-1)!;
  const num = (k: string) => (k.startsWith("#") ? Number(k.slice(1)) : undefined);
  const col = (c: string) => cut.body.rows.map((r) => num(cellKey(r[c] ?? null)) ?? 0);
  const add = (c: string) => col(c).reduce((a, b) => a + b, 0);
  const rough: { column: string; places: number }[] = [];
  const set: Record<string, string> = { [cut.label]: quoteText(String(last[cut.label])) };
  const numeric = t.columns.filter((c) => cut.body.rows.some((r) => num(cellKey(r[c] ?? null)) !== undefined));
  for (const c of t.columns) {
    const said = num(cellKey(last[c] ?? null));
    if (said === undefined) continue;
    const D = Math.max(0, ...cut.body.rows.concat(last).map((r) => /\.(\d+)\D*$/.exec(typeof r[c] === "number" ? String(Number((r[c] as number).toPrecision(12))) : String(r[c] ?? ""))?.[1].length ?? 0));
    const is = (x: number) => roundTo(x, D) === said;
    const e = (x: string) => `num(${printName(x)})`;
    const round = (x: string) => (D ? `round(${x}, ${D})` : `round(${x})`);
    const n = cut.body.rows.length;
    if (is(add(c))) set[c] = Number.isInteger(add(c)) && !D ? `sum(${e(c)})` : round(`sum(${e(c)})`);
    else {
      // A rate isn't added up: it's one total over another.
      const over = numeric.flatMap((a) => numeric.filter((b) => b !== a && a !== c && b !== c && add(b)).flatMap((b) => [1, 100].map((k) => ({ a, b, k })))).find(({ a, b, k }) => is((k * add(a)) / add(b)));
      if (over) set[c] = round(`sum(${e(over.a)}) / sum(${e(over.b)})${over.k > 1 ? " * 100" : ""}`);
      else if (is(add(c) / n)) set[c] = round(`mean(${e(c)})`);
      else if (said === Math.max(...col(c))) set[c] = `max(${e(c)})`;
      else if (D && n > 1 && Math.abs(said - add(c)) <= 0.5 * 10 ** -D * (n + 1)) {
        set[c] = `sum(${e(c)})`;
        rough.push({ column: c, places: D });
      } else return { stuck: c, gives: roundTo(add(c), D) };
    }
  }
  return { step: { op: "total", set }, rough };
}
