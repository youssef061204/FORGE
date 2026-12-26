/**
 * Scores the current pipeline on saved drafts, without a model. A tool must be
 * right on the task's own data and on a second data set and date it never saw.
 *
 *   npx tsx evaluation/dev3/replay.ts [--family=soon,stale] [--verbose] [--out=file.json]
 *
 * "any draft right" is the ceiling a better choice between drafts could reach.
 */
import { writeFileSync } from "node:fs";
import type { Recipe } from "../../src/core/recipe/schema";
import { compileRecipe, runPlan } from "../../src/core/recipe/engine";
import { profileTable, schemaOf } from "../../src/core/profile";
import { actionSpec } from "../../src/core/contracts/connector";
import { loadInputs, slotName } from "../../src/core/synth/crucible";
import { formatFromName } from "../../src/core/codec";
import type { Json } from "../../src/core/table";
import { score, type Mission, type Observed } from "../test2-runner";
import { build, inputsOf, loadTasks, readLines, Saved, type DevTask, type SavedDrafts } from "./common";

const args = new Map(process.argv.slice(2).map((a) => (a.includes("=") ? (a.split(/=(.*)/s).slice(0, 2) as [string, string]) : [a, "true"])));

/** Runs a recipe on one side of a task and compares what it wrote and proposed. */
async function check(recipe: Recipe, task: DevTask, side: DevTask | DevTask["probe"]): Promise<string | undefined> {
  const { files, hub } = await inputsOf(task.request, side);
  const taken = new Set<string>();
  const named = files.map((f) => ({ slot: slotName(f.name, taken), name: f.name, format: ((f as { format?: string }).format ?? formatFromName(f.name) ?? "json") as never, text: f.text }));
  try {
    const inputs = loadInputs(recipe, named);
    const actions = hub.connectedOperations().filter((o) => o.kind === "write").map(actionSpec);
    const plan = compileRecipe(recipe, Object.fromEntries(Object.entries(inputs).map(([k, t]) => [k, schemaOf(profileTable(t))])), { now: side.now, actions });
    const run = runPlan(plan, inputs, { now: side.now });
    const o: Observed = {
      outcome: "review", route: "SYNTHESIZE", permissions: [], duplicateWrites: 0, scheduled: true, modelCalls: 0,
      files: run.outputs.flatMap((x) => (x.kind === "file" ? [{ name: x.name, text: x.text }] : [])),
      calls: run.outputs.flatMap((x) => (x.kind === "action" ? x.calls.map((c) => ({ op: x.op, args: c.args as Record<string, Json> })) : [])),
    };
    return score({ ...task, expect: { route: "SYNTHESIZE", files: side.expect.files, calls: side.expect.calls } } as Mission, o).why;
  } catch (error) {
    return `crashed: ${(error as Error).message}`;
  }
}

async function main() {
  const saved = new Map(readLines<SavedDrafts>("evaluation/dev3/drafts/drafts.jsonl").map((d) => [d.id, d]));
  const families = args.get("--family")?.split(",");
  const tasks = loadTasks().filter((t) => saved.has(t.id) && (!families || families.includes(t.family)));
  const rows: { id: string; family: string; category: string; ok: boolean; any: boolean; outcome: string; why?: string }[] = [];
  for (const task of tasks) {
    const s = saved.get(task.id)!;
    const { result } = await build(task, new Saved(s.model, s.calls), 5);
    const wrong = async (r: Recipe) => (await check(r, task, task)) ?? (await check(r, task, task.probe).then((w) => w && `on the second data set: ${w}`));
    const why = result.winner ? await wrong(result.winner.recipe) : (result.reason ?? result.outcome);
    let any = !why;
    for (const c of result.candidates) if (!any && c.executed && c.recipe) any = !(await wrong(c.recipe));
    rows.push({ id: task.id, family: task.family, category: task.category, ok: !why, any, outcome: result.outcome, why });
    if (args.has("--verbose") && why) {
      console.log(`\n## ${task.id} ${result.outcome}${any ? " (another draft was right)" : ""}\n${task.request}\n   ${why.slice(0, 420)}`);
      const show = result.winner ? [{ recipe: result.winner.recipe, stage: "winner", diagnostics: undefined }] : result.candidates.slice(0, 6);
      for (const c of show) console.log(`   ${c.stage ?? "ran"}: ${c.recipe ? JSON.stringify({ steps: c.recipe.steps, outputs: c.recipe.outputs }).slice(0, 700) : "unreadable"} ${c.diagnostics?.[0] ? `=> ${c.diagnostics[0].message.slice(0, 200)}` : ""}`);
    }
  }
  const n = rows.length, pct = (k: number) => `${k}/${n} (${((100 * k) / n).toFixed(1)}%)`;
  const by = (key: "family" | "category") => [...new Set(rows.map((r) => r[key]))].map((k) => { const g = rows.filter((r) => r[key] === k); return `${k} ${g.filter((r) => r.ok).length}/${g.length}${key === "family" ? `(${g.filter((r) => r.any).length})` : ""}`; }).join("  ");
  console.log(`\nright ${pct(rows.filter((r) => r.ok).length)}; any draft right ${pct(rows.filter((r) => r.any).length)}; reviewed but wrong ${pct(rows.filter((r) => !r.ok && r.outcome === "review").length)}`);
  console.log(by("category") + "\n" + by("family"));
  if (args.get("--out")) writeFileSync(args.get("--out")!, JSON.stringify(rows, null, 1));
  process.exit(0);
}
void main();
