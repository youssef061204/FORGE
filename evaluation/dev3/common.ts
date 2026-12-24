/** Shared by the collector and the feature builder: runs one development task, live or from saved drafts. */
import { readFileSync } from "node:fs";
import type { BuildEvent, BuildEventBody } from "../../src/core/events/types";
import type { GenerateRequest, GenerateResult, ModelTransport } from "../../src/core/synth/transport";
import { runCrucible, type CrucibleResult } from "../../src/core/synth/crucible";
import { BuildService } from "../../src/server/builds";
import { Bus } from "../../src/server/bus";
import { FixtureConnector, type FixtureSpec } from "../../src/server/connectors/fixture";
import { ConnectorHub } from "../../src/server/connectors/hub";
import { openDatabase } from "../../src/server/store/db";
import { Repo } from "../../src/server/store/repo";
import type { Mission } from "../test2-runner";

type Side = Pick<Mission, "now" | "files" | "connectors" | "expect">;
export type DevTask = Mission & { family: string; probe: Side };
export type SavedCall = { purpose: string; seed: number; text: string; ms: number };
export type SavedDrafts = { id: string; model: string; calls: SavedCall[]; ms: number };

export const readLines = <T>(path: string): T[] => readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as T);
export const loadTasks = () => readLines<DevTask>("evaluation/dev3/tasks.jsonl");

export class Recording implements ModelTransport {
  readonly id = "recording";
  readonly provenance = "live" as const;
  calls: SavedCall[] = [];
  constructor(private readonly inner: ModelTransport) {}
  get model() {
    return this.inner.model;
  }
  async generate(r: GenerateRequest): Promise<GenerateResult> {
    const out = await this.inner.generate(r);
    this.calls.push({ purpose: r.purpose, seed: r.seed, text: out.text, ms: out.ms });
    return out;
  }
}

/** Saved drafts answer by purpose and seed, so a changed pipeline can be tried on them without a model. */
export class Saved implements ModelTransport {
  readonly id = "saved";
  readonly provenance = "scripted" as const;
  constructor(readonly model: string, private readonly calls: SavedCall[]) {}
  async generate(r: GenerateRequest): Promise<GenerateResult> {
    const c = this.calls.find((x) => x.purpose === r.purpose && x.seed === r.seed);
    if (!c) throw new Error("no saved draft");
    return { text: c.text, promptTokens: 0, completionTokens: 0, ms: 0 };
  }
}

/** The files a build would see: the attached ones and what the connected services return. */
export async function inputsOf(request: string, side: Side) {
  const hub = new ConnectorHub();
  for (const spec of side.connectors) hub.register(new FixtureConnector(spec as unknown as FixtureSpec));
  const builds = new BuildService(new Repo(openDatabase(":memory:")), new Bus(), hub);
  const files = [...side.files.map((f) => ({ name: f.name, format: f.format as never, text: f.text })), ...(await builds.connectorInputs(request))];
  return { files, hub };
}

export async function build(task: DevTask, transport: ModelTransport, drafts: number): Promise<{ result: CrucibleResult; events: BuildEvent[] }> {
  const { files, hub } = await inputsOf(task.request, task);
  const events: BuildEvent[] = [];
  const emit = (b: BuildEventBody) => void events.push({ buildId: task.id, seq: events.length, atMs: 0, ...b } as BuildEvent);
  const result = await runCrucible(task.request, files, { transport, emit, drafts, now: task.now, operations: hub.connectedOperations(), enabled: hub.enabled(), exhaustive: true, budgetMs: 240_000 });
  return { result, events };
}
