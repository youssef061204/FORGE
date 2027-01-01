/**
 * How often is the learned recipe right on a second file, and how many small
 * questions does it take? A plain JavaScript truth function plays the person:
 * it sees the same extra row and picks the report that is right.
 *
 *   npx tsx evaluation/teach/asked.ts --set=practice --per=10 --hint=no --max=5
 */
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { readFileSync, writeFileSync } from "node:fs";
import type { Json, Row, Table } from "../../src/core/table";
import { keyOfTable } from "../../src/core/teach/ask";
import { readReport } from "../../src/core/teach/learn";
import { perColumn } from "../../src/core/teach/mistakes";
import { answer, begin } from "../../src/core/teach/session";
import { trustIn } from "../../src/core/teach/trust";
import { inputsOf, runOn, same, textOf, type Expect, type Task } from "./dev3";

type Truth = (files: Record<string, Row[]>, now: string) => { files: Expect[] };

/** The tasks of one set, and who answers for each. */
async function load(set: string): Promise<{ tasks: Task[]; truths: Map<string, Truth> }> {
  if (set !== "dev3") return (await import(`./${set}.mjs`)) as { tasks: Task[]; truths: Map<string, Truth> };
  const { truths } = (await import("../dev3/make.mjs" as string)) as { truths: Map<string, (rows: Row[], now: string) => { files: Expect[] }> };
  const tasks = readFileSync("evaluation/dev3/tasks.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l) as Task & { connectors: unknown[] }).filter((t) => !t.connectors.length && t.expect.files);
  return { tasks, truths: new Map(tasks.filter((t) => t.files.length === 1).map((t) => [t.id, (f: Record<string, Row[]>, now: string) => truths.get(t.id)!(Object.values(f)[0], now)])) };
}

/** Cells as the truth function expects them: numbers as numbers. */
const typed = (t: Table) => {
  const numeric = new Set(t.columns.filter((c) => t.rows.every((r) => r[c] === "" || r[c] === null || (r[c] !== "" && !Number.isNaN(Number(r[c]))))));
  return t.rows.map((r) => Object.fromEntries(t.columns.map((c) => [c, numeric.has(c) && r[c] !== "" && r[c] !== null ? Number(r[c]) : (r[c] as Json)])) as Row);
};

export function teach(task: Task, truth: Truth | undefined, o: { hint: boolean; max: number }) {
  const e = task.expect.files![0];
  let s = begin(inputsOf(task.files), { name: e.name, format: e.format, text: textOf(e) }, { now: task.now, hint: o.hint ? task.request : undefined });
  while (truth && s.question && s.asked < o.max) {
    const q = s.question;
    let option = -2;
    let written: Table | undefined;
    try {
      const a = truth(Object.fromEntries(task.files.map((f, i) => [f.name.replace(/\.\w+$/, ""), typed(q.tables[s.inputs[i].slot])])), task.now).files[0];
      const r = { name: a.name, format: a.format, text: textOf(a) };
      // Divided by nothing: nobody would write that in a report.
      if (/\b(NaN|Infinity)\b/.test(r.text)) throw new Error("no answer");
      const keys = [keyOfTable(readReport(r).table), keyOfTable(readReport(r).table, true), ...(a.format === "json" ? [keyOfTable(readReport(r, true).table)] : [])];
      // The exact order first: a list in A-Z order looks the same as one in no order.
      option = q.options.findIndex((x) => x.key === keys[0]);
      if (option < 0) option = q.options.findIndex((x) => keys.includes(x.key));
      // None of the choices is right, so the person writes what the report should say.
      if (option < 0) written = readReport(r).table;
      // How figures are written: the text itself decides, by the cells in question.
      if (q.style) {
        const t = readReport(r).table;
        const cells = (x: Table) => x.rows.map((row) => q.style!.map((c) => String(row[c] ?? "")).join("|")).join("\n");
        option = q.options.findIndex((x) => cells(x) === cells(t));
        if (option < 0) option = -2;
      }
    } catch {
      option = -2;
    }
    // A row the person could never have is skipped, not answered.
    s = answer(s, option === -2 ? "skip" : option < 0 ? { table: written! } : { option });
  }
  const good = s.lessons.map((l) => {
    const text = runOn(l.recipe, task.probe.files, task.probe.now);
    return text !== undefined && same(task.probe.expect.files![0], text);
  });
  const cols = readReport({ name: e.name, format: e.format, text: textOf(e) }).table.columns.length;
  const trust = s.lessons[0] ? trustIn(s.lessons[0].recipe, perColumn(s.lessons[0], cols), s.hint ?? "") : "none";
  return { rank: good.indexOf(true), trust, asked: s.asked, found: s.lessons.length, cost: s.lessons[0]?.cost, second: s.lessons[1]?.cost, cells: readReport({ name: e.name, format: e.format, text: textOf(e) }).table.rows.length, columns: readReport({ name: e.name, format: e.format, text: textOf(e) }).table.columns.length, open: !!s.question, top: s.lessons[0] && JSON.stringify(s.lessons[0].recipe.steps) };
}

if (!isMainThread && workerData?.asked) {
  const { set, ids, hint, max } = workerData as { set: string; ids: string[]; hint: boolean; max: number };
  const { tasks: all, truths } = await load(set);
  const tasks = new Map(all.map((t) => [t.id, t]));
  for (const id of ids) {
    const t = tasks.get(id)!;
    const t0 = Date.now();
    try {
      parentPort!.postMessage({ id, family: t.family, ...teach(t, truths.get(id), { hint, max }), ms: Date.now() - t0 });
    } catch (x) {
      parentPort!.postMessage({ id, family: t.family, rank: -1, asked: 0, ms: Date.now() - t0, top: String((x as Error).stack).slice(0, 300) });
    }
  }
} else if (isMainThread && process.argv[1]?.includes("asked")) {
  const args = new Map(process.argv.slice(2).map((a) => a.split(/=(.*)/s).slice(0, 2) as [string, string]));
  const per = Number(args.get("--per") ?? 6);
  const only = args.get("--family")?.split(",");
  const count = new Map<string, number>();
  const set = args.get("--set") ?? "dev3";
  const ids = (await load(set)).tasks.filter((t) => {
    if (only && !only.includes(t.family)) return false;
    count.set(t.family, (count.get(t.family) ?? 0) + 1);
    return count.get(t.family)! <= per;
  }).map((t) => t.id);
  const N = Number(args.get("--workers") ?? 8);
  type R = { id: string; family: string; rank: number; asked: number; ms: number; top?: string; trust?: string };
  const results: R[] = [];
  let open = N;
  for (let w = 0; w < N; w++) {
    const worker = new Worker(`import { register } from "tsx/esm/api"; register(); await import(${JSON.stringify(new URL(import.meta.url).href)});`, { eval: true, workerData: { asked: true, set, ids: ids.filter((_, i) => i % N === w), hint: args.get("--hint") !== "no", max: Number(args.get("--max") ?? 5) } });
    worker.on("message", (m: R) => results.push(m));
    worker.on("error", (e) => console.log("worker", e));
    worker.on("exit", () => {
      if (--open) return;
      for (const f of new Set(results.map((r) => r.family))) {
        const rs = results.filter((r) => r.family === f).sort((a, b) => (a.id < b.id ? -1 : 1));
        const ok = rs.filter((r) => r.rank === 0).length;
        console.log(`${f.padEnd(11)} right ${ok}/${rs.length}  in list ${rs.filter((r) => r.rank >= 0).length}  questions ${(rs.reduce((s, r) => s + r.asked, 0) / rs.length).toFixed(1)}  ${Math.max(...rs.map((r) => r.ms))}ms`);
        const bad = rs.find((r) => r.rank !== 0);
        if (bad) console.log(`    ${bad.id} asked ${bad.asked}: ${bad.top?.slice(0, 240)}`);
      }
      if (args.get("--log")) writeFileSync(args.get("--log")!, results.map((r) => JSON.stringify(r)).join("\n") + "\n");
      // What a person sees: "sure", "check these figures", "a guess", or no rule at all.
      for (const t of ["sure", "check", "guess", "none"]) {
        const rs = results.filter((r) => (r.trust ?? "none") === t);
        if (rs.length) console.log(`said ${t.padEnd(5)} ${rs.length}, right ${rs.filter((r) => r.rank === 0).length} (${((100 * rs.filter((r) => r.rank === 0).length) / rs.length).toFixed(1)}%)`);
      }
      const ok = results.filter((r) => r.rank === 0).length;
      console.log(`right ${ok}/${results.length} (${((100 * ok) / results.length).toFixed(1)}%), questions per task ${(results.reduce((s, r) => s + r.asked, 0) / results.length).toFixed(2)}`);
    });
  }
}
