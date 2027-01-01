/**
 * Puts one slip into a report that was right (digits swapped, a figure off by
 * a little, a wrong word) and asks whether the finder points at that cell.
 * With --clean it checks reports with no slip that FORGE can't explain either.
 *
 *   npx tsx evaluation/teach/mistakes.ts --set=practice --per=2
 */
import { DOUBT, findMistake, GUESS, perColumn } from "../../src/core/teach/mistakes";
import { begin } from "../../src/core/teach/session";
import { readReport } from "../../src/core/teach/learn";
import { inputsOf, textOf, type Task } from "./dev3";
import { rng } from "./kit.mjs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

/** One wrong cell, the way people get cells wrong. */
function slip(task: Task, seed: number) {
  const e = structuredClone(task.expect.files![0]);
  const r = rng(seed);
  const rows = e.rows as string[][];
  const spots = rows.slice(1).flatMap((row, i) => row.map((v, j) => ({ i, j, v }))).filter((s) => s.v !== '' && /^-?\d+(\.\d+)?$/.test(s.v) && Number(s.v) > 9);
  if (!spots.length || rows.length < 5) return undefined;
  const s = spots[Math.floor(r() * spots.length)];
  const d = s.v.replace(/[^\d]/g, "").length;
  const swapped = s.v.replace(/(\d)(\d)(?!.*\d\d)/, "$2$1");
  const wrong = swapped !== s.v && Number(swapped) !== Number(s.v) && r() < 0.6 && !/^0\d/.test(swapped) ? swapped : String(Number((Number(s.v) + (r() < 0.5 ? 1 : -1) * 10 ** Math.floor(r() * Math.min(2, d))).toFixed(2)));
  rows[s.i + 1][s.j] = wrong;
  return { e, row: s.i, column: rows[0][s.j], right: s.v, wrong };
}

if (!isMainThread) {
  const { set, ids, clean } = workerData as { set: string; ids: string[]; clean: boolean };
  const { tasks } = (await import(`./${set}.mjs`)) as { tasks: Task[] };
  for (const id of ids) {
    const t = tasks.find((x) => x.id === id)!;
    const s = clean ? { e: t.expect.files![0], row: -1, column: "", right: "", wrong: "" } : slip(t, 7 + id.length * 31 + Number(id.at(-1)));
    if (!s) {
      parentPort!.postMessage({ id, kind: "skip" });
      continue;
    }
    const report = { name: s.e.name, format: s.e.format, text: textOf(s.e) };
    const t0 = Date.now();
    const first = begin(inputsOf(t.files), report, { now: t.now, hint: t.request });
    const columns = readReport(report).table.columns.length;
    const top = first.lessons[0];
    const m = top && perColumn(top, columns) < DOUBT ? undefined : findMistake(inputsOf(t.files), report, { now: t.now, hint: t.request, than: top?.cost });
    const believed = !m && top && perColumn(top, columns) < GUESS;
    const kind = clean ? (m ? "false alarm" : "fine") : believed ? "believed" : !m ? "silent" : m.row === s.row && m.column === s.column ? (Number(m.gives) === Number(s.right) ? "found" : "found, other value") : "wrong cell";
    parentPort!.postMessage({ id, kind, ms: Date.now() - t0, slip: `${s.column} row ${s.row}: ${s.right} -> ${s.wrong}`, said: m && `${m.column} row ${m.row}: ${m.says} -> ${m.gives}`, rule: believed ? JSON.stringify(first.lessons[0].recipe.steps).slice(0, 200) : undefined });
  }
} else {
  const args = new Map(process.argv.slice(2).map((a) => a.split(/=(.*)/s).slice(0, 2) as [string, string]));
  const set = args.get("--set") ?? "practice";
  const per = Number(args.get("--per") ?? 1);
  const count = new Map<string, number>();
  const ids = ((await import(`./${set}.mjs`)) as { tasks: Task[] }).tasks.filter((t) => t.expect.files![0].format === "csv" && (count.set(t.family, (count.get(t.family) ?? 0) + 1), count.get(t.family)! <= per)).map((t) => t.id);
  const results: { id: string; kind: string; ms: number; slip: string; said?: string; rule?: string }[] = [];
  let open = 8;
  for (let w = 0; w < 8; w++) {
    const worker = new Worker(`import { register } from "tsx/esm/api"; register(); await import(${JSON.stringify(new URL(import.meta.url).href)});`, { eval: true, workerData: { set, clean: args.has("--clean"), ids: ids.filter((_, i) => i % 8 === w) } });
    worker.on("message", (m) => results.push(m));
    worker.on("error", (e) => console.log("worker", e));
    worker.on("exit", () => {
      if (--open) return;
      const real = results.filter((r) => r.kind !== "skip");
      for (const r of real.filter((x) => !x.kind.startsWith("found") && x.kind !== "fine")) console.log(r.kind.padEnd(10), r.id, r.slip, "|", r.said ?? "", r.rule ?? "", `${r.ms}ms`);
      const n = (k: string) => real.filter((r) => r.kind === k).length;
      console.log(`slips ${real.length}: found ${n("found")}, right cell but another value ${n("found, other value")}, wrong cell ${n("wrong cell")}, said nothing ${n("silent")}, took the slip as true ${n("believed")}, false alarms on clean reports ${n("false alarm")} of ${n("false alarm") + n("fine")}`);
    });
  }
}
