/**
 * Saves the model's raw drafts for the development tasks. Resumable: tasks
 * already in the output are skipped.
 *
 *   npx tsx evaluation/dev3/collect.ts [--drafts=5] [--per-family=44] [--minutes=300]
 */
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { chooseModel, discoverOllama, OllamaTransport } from "../../src/server/models/ollama";
import { build, loadTasks, readLines, Recording, type SavedDrafts } from "./common";

async function main() {
  const args = new Map(process.argv.slice(2).map((a) => a.split("=") as [string, string]));
  const drafts = Number(args.get("--drafts") ?? 5);
  const perFamily = Number(args.get("--per-family") ?? 44);
  const stopAt = Date.now() + Number(args.get("--minutes") ?? 300) * 60_000;
  const out = "evaluation/dev3/drafts/drafts.jsonl";
  mkdirSync("evaluation/dev3/drafts", { recursive: true });
  const done = new Set(existsSync(out) ? readLines<SavedDrafts>(out).map((d) => d.id) : []);
  const found = await discoverOllama();
  const model = chooseModel(found?.models ?? [])!;
  const live = new OllamaTransport(found!.url, model);
  // Variation first, family second: stopping early still leaves every family covered.
  const queue = loadTasks().filter((t) => Number(t.id.split("-")[1]) < perFamily && !done.has(t.id)).sort((a, b) => a.id.split("-")[1].localeCompare(b.id.split("-")[1]));
  console.log(`${queue.length} tasks to draft with ${model}; ${done.size} already saved`);
  let n = 0;
  const started = Date.now();
  for (const task of queue) {
    if (Date.now() > stopAt) break;
    const t0 = Date.now();
    const rec = new Recording(live);
    try {
      await build(task, rec, drafts);
    } catch (error) {
      console.log(task.id, "failed", (error as Error).message);
      continue;
    }
    appendFileSync(out, JSON.stringify({ id: task.id, model, calls: rec.calls, ms: Date.now() - t0 }) + "\n");
    if (++n % 25 === 0) console.log(`${n} saved, ${((Date.now() - started) / 1000 / n).toFixed(1)} s each`);
  }
  console.log(`done: ${n} saved in ${((Date.now() - started) / 60000).toFixed(1)} minutes`);
  process.exit(0);
}
void main();
