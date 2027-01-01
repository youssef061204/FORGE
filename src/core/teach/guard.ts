/** What is different about a new file, compared with the one the recipe was learned from. */
import type { Recipe } from "../recipe/schema";
import { cellKey, daysOf, numbersOf } from "./features";
import type { TeachInput } from "./learn";

export type Note = { level: "stop" | "look"; text: string };

const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

export function checkNewFile(recipe: Recipe, example: TeachInput[], fresh: TeachInput[]): Note[] {
  const out: Note[] = [];
  const body = JSON.stringify(recipe.steps);
  for (const was of example) {
    if (!recipe.inputs.some((i) => i.slot === was.slot)) continue;
    const is = fresh.find((f) => f.slot === was.slot);
    if (!is) {
      out.push({ level: "stop", text: `The ${was.slot} file is missing.` });
      continue;
    }
    const uses = (c: string) => new RegExp(`(?<![\\p{L}\\p{N}_])${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "u").test(body);
    const gone = was.table.columns.filter((c) => !is.table.columns.includes(c));
    const needed = gone.filter(uses);
    if (needed.length) {
      const extra = is.table.columns.filter((c) => !was.table.columns.includes(c));
      out.push({ level: "stop", text: `${was.slot} has no column called ${list(needed.map((c) => `"${c}"`))}${extra.length ? `; it has ${list(extra.slice(0, 5).map((c) => `"${c}"`))} instead` : ""}.` });
    }
    if (!is.table.rows.length) out.push({ level: "stop", text: `${was.slot} has no rows.` });
    for (const c of was.table.columns) {
      if (!is.table.columns.includes(c) || !uses(c)) continue;
      const [a, b] = [was.table.rows.map((r) => r[c] ?? null), is.table.rows.map((r) => r[c] ?? null)];
      const blank = (vs: typeof a) => vs.filter((v) => cellKey(v) === "").length;
      for (const [kind, read] of [["a number", numbersOf], ["a date", daysOf]] as const) {
        if (!read(a) || read(b) || blank(b) === b.length) continue;
        const odd = [...new Set(b.filter((v) => cellKey(v) !== "" && !read([v])).map(String))];
        out.push({ level: "stop", text: `"${c}" should be ${kind} on every row, but ${is.slot} says ${list(odd.slice(0, 3).map((v) => `"${v.slice(0, 30)}"`))}.` });
      }
      if (!blank(a) && blank(b)) out.push({ level: "look", text: `${blank(b)} ${blank(b) === 1 ? "row has" : "rows have"} no ${c}. Your example never did.` });
      // A rule that names values can't know what to do with a new one.
      const seen = new Map(a.map((v) => [cellKey(v), String(v)]));
      const named = seen.size <= 12 && [...seen.values()].some((v) => v && body.includes(`'${v.replaceAll("'", "\\'")}'`));
      const fresh2 = named ? [...new Map(b.filter((v) => cellKey(v) !== "" && !seen.has(cellKey(v))).map((v) => [cellKey(v), String(v)])).values()] : [];
      if (fresh2.length) out.push({ level: "look", text: `${list(fresh2.slice(0, 4).map((v) => `"${v.slice(0, 30)}"`))} ${fresh2.length === 1 ? "is" : "are"} new in "${c}". The rule only knows ${list([...seen.values()].filter(Boolean).slice(0, 6).map((v) => `"${v}"`))}, so check those rows.` });
    }
  }
  return out;
}
