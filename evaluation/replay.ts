/**
 * Replays the drafts recorded on an evaluation's tapes through the current
 * pipeline, without a model. It answers one question while developing: how
 * many recorded failures would the host now repair or catch by itself? The
 * numbers are never published as results; only live runs are.
 *
 *   npx tsx evaluation/replay.ts evaluation/results/<run> [--set=test2] [--only=t01] [--show]
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BuildEvent, BuildEventBody } from "../src/core/events/types";
import type { GenerateRequest, ModelTransport } from "../src/core/synth/transport";
import { runProductMission } from "./test2-product";
import { score, type Mission } from "./test2-runner";

const [dir, ...rest] = process.argv.slice(2);
const args = new Map(rest.map((a) => a.split("=") as [string, string]));
const missions = (JSON.parse(readFileSync(`evaluation/${args.get("--set") ?? "test2"}/missions.json`, "utf8")) as { cases: Mission[] }).cases;
const only = args.get("--only")?.split(",");

class TapeTransport implements ModelTransport {
  readonly id = "tape";
  readonly model = "tape";
  readonly provenance = "scripted" as const;
  private drafts = new Map<string, string>();
  constructor(private readonly events: BuildEvent[]) {
    for (const e of events) if (e.t === "candidate.delta") this.drafts.set(e.id, (this.drafts.get(e.id) ?? "") + e.text);
  }
  async generate(r: GenerateRequest) {
    const done = (text: string) => ({ text, promptTokens: 0, completionTokens: 0, ms: 0 });
    if (r.purpose === "intent") {
      const e = this.events.find((x) => x.t === "intent.ready") as Extract<BuildEvent, { t: "intent.ready" }> | undefined;
      return done(JSON.stringify({ title: e?.title ?? "", restatement: e?.restatement ?? "", outputs: [], needs: e?.needs ?? [], feasible: true, missing: "", question: "" }));
    }
    const n = r.seed % 1000;
    const depth = Math.floor(r.seed / 1000);
    const id = `d${n}` + ["", "r1", "r1r2"][depth];
    const text = this.drafts.get(id);
    if (text === undefined) throw new Error("the tape has no such draft");
    return done(text);
  }
}

async function main() {
  let passed = 0;
  let n = 0;
  for (const file of readdirSync(join(dir, "tapes")).sort()) {
    const id = file.replace(/\.json$/, "");
    const mission = missions.find((m) => m.id === id);
    if (!mission || (only && !only.includes(id))) continue;
    const tape = JSON.parse(readFileSync(join(dir, "tapes", file), "utf8")) as { events: BuildEvent[] };
    const events: BuildEvent[] = [];
    let seq = 0;
    const emit = (b: BuildEventBody) => events.push({ buildId: id, seq: seq++, atMs: 0, ...b } as BuildEvent);
    let result: { passed: boolean; why?: string };
    try {
      result = score(mission, await runProductMission(mission, new TapeTransport(tape.events) as never, 5, emit, events));
    } catch (error) {
      result = { passed: false, why: `crashed: ${(error as Error).stack?.slice(0, 300)}` };
    }
    n++;
    if (result.passed) passed++;
    console.log(id, result.passed ? "PASS" : "fail", (result.why ?? "").slice(0, 230));
    if (args.has("--show"))
      for (const e of events) {
        if (e.t === "candidate.rejected") console.log("   ", e.id, e.stage, e.reason.slice(0, 200));
        if (e.t === "check.result" && (e.name === "Host repair" || !e.passed)) console.log("   ", e.id, e.passed ? "repair" : "FAILS", e.name, "|", (e.detail ?? "").slice(0, 160));
        if (e.t === "review.ready") console.log("    chosen", e.candidate);
      }
  }
  console.log(`${passed} of ${n} recorded failures now pass`);
  process.exit(0);
}
void main();
