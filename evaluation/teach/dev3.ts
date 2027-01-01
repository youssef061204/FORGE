/** Development check: learn from one file and its report, then run on a second file the search never saw. */
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { decode, formatFromName, type Format } from "../../src/core/codec";
import { profileTable, schemaOf } from "../../src/core/profile";
import { compileRecipe, runPlan } from "../../src/core/recipe/engine";
import type { Recipe } from "../../src/core/recipe/schema";
import { keyOf, type Json } from "../../src/core/table";
import { parseDelimited } from "../../src/core/codec/csv";
import { learn } from "../../src/core/teach/learn";
import { slotName } from "../../src/core/synth/crucible";

export type Expect = { name: string; format: Format; rows?: string[][]; value?: Json; lines?: string[]; anyOrder?: boolean };
export type FileIn = { name: string; format: string; text: string };
export type Task = { id: string; family: string; request: string; now: string; files: FileIn[]; expect: { files?: Expect[] }; probe: { now: string; files: FileIn[]; expect: { files?: Expect[] } } };

const quote = (c: string) => (/[",\n]|^\s|\s$/.test(c) ? `"${c.replaceAll('"', '""')}"` : c);
export const textOf = (e: Expect) => (e.format === "json" ? JSON.stringify(e.value) : e.format === "text" ? e.lines!.map((l) => l + "\n").join("") : e.rows!.map((r) => r.map(quote).join(e.format === "tsv" ? "\t" : ",")).join("\n") + "\n");
export function inputsOf(files: FileIn[]) {
  const taken = new Set<string>();
  return files.map((f) => {
    const format = (formatFromName(f.name) ?? f.format) as Format;
    return { slot: slotName(f.name, taken), format, table: decode(f.text, format).table };
  });
}
export function same(e: Expect, text: string): boolean {
  if (e.format === "json") return keyOf(JSON.parse(text)) === keyOf(e.value!);
  if (e.format === "text") return text === textOf(e);
  const p = parseDelimited(text, { delimiter: e.format === "tsv" ? "\t" : "," });
  const sort = (rows: string[][]) => (e.anyOrder ? [rows[0], ...rows.slice(1).sort((a, b) => (a.join("\u0001") < b.join("\u0001") ? -1 : 1))] : rows);
  return JSON.stringify(sort([p.columns, ...p.rows])) === JSON.stringify(sort(e.rows!));
}
export function runOn(recipe: Recipe, files: FileIn[], now: string): string | undefined {
  try {
    const inputs = inputsOf(files);
    const plan = compileRecipe(recipe, Object.fromEntries(inputs.map((i) => [i.slot, schemaOf(profileTable(i.table))])), { now });
    const out = runPlan(plan, Object.fromEntries(inputs.map((i) => [i.slot, i.table])), { now }).outputs[0];
    return out.kind === "file" ? out.text : undefined;
  } catch {
    return undefined;
  }
}

if (!isMainThread && workerData?.tasks) {
  const { tasks, hint } = workerData as { tasks: Task[]; hint: boolean };
  for (const t of tasks) {
    const e = t.expect.files![0];
    const t0 = Date.now();
    try {
      const r = learn(inputsOf(t.files), { name: e.name, format: e.format, text: textOf(e) }, { now: t.now, hint: hint ? t.request : undefined });
      const right = r.lessons.map((l) => {
        const text = runOn(l.recipe, t.probe.files, t.probe.now);
        return text !== undefined && same(t.probe.expect.files![0], text);
      });
      parentPort!.postMessage({ id: t.id, family: t.family, found: r.lessons.length, rank: right.indexOf(true), ms: Date.now() - t0, top: r.lessons[0] && JSON.stringify(r.lessons[0].recipe.steps), good: right.includes(true) ? JSON.stringify(r.lessons[right.indexOf(true)].recipe.steps) : undefined });
    } catch (x) {
      parentPort!.postMessage({ id: t.id, family: t.family, found: 0, rank: -1, ms: Date.now() - t0, top: String((x as Error).stack).slice(0, 300) });
    }
  }
} else if (process.argv[1]?.includes("dev3")) {
  const args = new Map(process.argv.slice(2).map((a) => a.split(/=(.*)/s).slice(0, 2) as [string, string]));
  const per = Number(args.get("--per") ?? 6);
  const only = args.get("--family")?.split(",");
  const count = new Map<string, number>();
  const tasks = readFileSync("evaluation/dev3/tasks.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l) as Task & { connectors: unknown[] }).filter((t) => {
    if (t.connectors.length || !t.expect.files || (only && !only.includes(t.family))) return false;
    const k = count.get(t.family) ?? 0;
    count.set(t.family, k + 1);
    return k < per;
  });
  const N = Number(args.get("--workers") ?? 8);
  type R = { id: string; family: string; found: number; rank: number; ms: number; top?: string; good?: string };
  const results: R[] = [];
  let open = N;
  for (let w = 0; w < N; w++) {
    const worker = new Worker(`import { register } from ${JSON.stringify("tsx/esm/api")}; register(); await import(${JSON.stringify(new URL(import.meta.url).href)});`, { eval: true, workerData: { tasks: tasks.filter((_, i) => i % N === w), hint: args.get("--hint") !== "no" } });
    worker.on("message", (m: R) => results.push(m));
    worker.on("error", (e) => console.log("worker", e.message));
    worker.on("exit", () => {
      if (--open) return;
      const families = [...new Set(results.map((r) => r.family))];
      for (const f of families) {
        const rs = results.filter((r) => r.family === f);
        const first = rs.filter((r) => r.rank === 0).length;
        const miss = rs.find((r) => r.rank !== 0);
        console.log(f.padEnd(11), `right ${first}/${rs.length}  in list ${rs.filter((r) => r.rank >= 0).length}  found ${rs.filter((r) => r.found).length}  ${Math.max(...rs.map((r) => r.ms))}ms`, miss ? `\n    ${miss.id}: ${miss.top?.slice(0, 330)}${miss.good ? `\n      want: ${miss.good.slice(0, 330)}` : ""}` : "");
      }
      const n = results.length;
      console.log(`right first time ${results.filter((r) => r.rank === 0).length}/${n}, somewhere in the list ${results.filter((r) => r.rank >= 0).length}/${n}, wrong ${results.filter((r) => r.found && r.rank !== 0).length}, nothing ${results.filter((r) => !r.found).length}`);
    });
  }
}
