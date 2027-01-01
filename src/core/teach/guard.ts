/** What is different about a new file, compared with the one the recipe was learned from. */
import type { Recipe } from "../recipe/schema";
import { cellKey, daysOf, numbersOf } from "./features";
import type { Table } from "../table";

export type Note = { level: "stop" | "look"; text: string };

const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** What the example file was like, without any of its rows, so it can travel with the finished tool. */
export type Facts = { slot: string; columns: { name: string; used: boolean; kind?: "a number" | "a date"; full: boolean; /** the values a rule that names values knows about */ known?: string[] }[] }[];
type Named = { slot: string; table: Table };

export function factsOf(recipe: Recipe, example: Named[]): Facts {
  const body = JSON.stringify(recipe.steps);
  return example.filter((e) => recipe.inputs.some((i) => i.slot === e.slot)).map((e) => ({
    slot: e.slot,
    columns: e.table.columns.map((name) => {
      const used = new RegExp(`(?<![\\p{L}\\p{N}_])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "u").test(body);
      const vs = e.table.rows.map((r) => r[name] ?? null);
      const seen = new Map(vs.map((v) => [cellKey(v), String(v)]));
      const known = used && seen.size <= 12 && [...seen.values()].some((v) => v && body.includes(`'${v.replaceAll("'", "\\'")}'`));
      return { name, used, kind: !used ? undefined : numbersOf(vs) ? "a number" as const : daysOf(vs) ? "a date" as const : undefined, full: vs.every((v) => cellKey(v) !== ""), ...(known ? { known: [...seen.values()].filter((v) => v && v !== "null") } : {}) };
    }),
  }));
}

export function checkNewFile(facts: Facts, fresh: Named[]): Note[] {
  const out: Note[] = [];
  for (const was of facts) {
    const is = fresh.find((f) => f.slot === was.slot);
    if (!is) {
      out.push({ level: "stop", text: `The ${was.slot} file is missing.` });
      continue;
    }
    const needed = was.columns.filter((c) => c.used && !is.table.columns.includes(c.name)).map((c) => c.name);
    if (needed.length) {
      const extra = is.table.columns.filter((c) => !was.columns.some((w) => w.name === c));
      out.push({ level: "stop", text: `${was.slot} has no column called ${list(needed.map((c) => `“${c}”`))}${extra.length ? `; it has ${list(extra.slice(0, 5).map((c) => `“${c}”`))} instead` : ""}.` });
    }
    if (!is.table.rows.length) out.push({ level: "stop", text: `${was.slot} has no rows.` });
    for (const c of was.columns) {
      if (!c.used || !is.table.columns.includes(c.name)) continue;
      const vs = is.table.rows.map((r) => r[c.name] ?? null);
      const blank = vs.filter((v) => cellKey(v) === "").length;
      const read = c.kind === "a number" ? numbersOf : daysOf;
      if (c.kind && blank < vs.length && !read(vs)) {
        const odd = [...new Set(vs.filter((v) => cellKey(v) !== "" && !read([v])).map(String))];
        out.push({ level: "stop", text: `“${c.name}” should be ${c.kind} on every line, but ${was.slot} says ${list(odd.slice(0, 3).map((v) => `“${v.slice(0, 30)}”`))}.` });
      }
      if (c.full && blank) out.push({ level: "look", text: `${blank} ${blank === 1 ? "line has" : "lines have"} no ${c.name}. Your example always did.` });
      // A rule that names values can't know what to do with a new one.
      const known = new Set(c.known?.map((v) => cellKey(v)));
      const novel = c.known ? [...new Map(vs.filter((v) => cellKey(v) !== "" && !known.has(cellKey(v))).map((v) => [cellKey(v), String(v)])).values()] : [];
      if (novel.length) out.push({ level: "look", text: `${list(novel.slice(0, 4).map((v) => `“${v.slice(0, 30)}”`))} ${novel.length === 1 ? "is" : "are"} new in “${c.name}”. The rule only knows ${list(c.known!.slice(0, 6).map((v) => `“${v}”`))}, so check those lines.` });
    }
  }
  return out;
}
