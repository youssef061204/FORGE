/**
 * Test set 2, product mode: the whole path a person takes, on fixtures.
 * Build (fresh local inference) -> approve through BuildService.approve, which
 * re-derives the program and grants from the stored events -> run through the
 * broker -> repeat the event -> each scheduled tick through Scheduler.fire.
 * Fixture connectors are generic (src/server/connectors/fixture.ts).
 */
import { randomUUID } from "node:crypto";
import { permissionsOf } from "../src/core/contracts/passport";
import type { BuildEvent, BuildEventBody } from "../src/core/events/types";
import { runCrucible } from "../src/core/synth/crucible";
import { BuildService } from "../src/server/builds";
import { Broker } from "../src/server/broker/broker";
import { Bus } from "../src/server/bus";
import { FixtureConnector, type FixtureSpec } from "../src/server/connectors/fixture";
import { ConnectorHub } from "../src/server/connectors/hub";
import type { OllamaTransport } from "../src/server/models/ollama";
import { SandboxPool } from "../src/server/sandbox/pool";
import { Scheduler } from "../src/server/scheduler";
import { openDatabase } from "../src/server/store/db";
import { Repo } from "../src/server/store/repo";
import { defaultGrants, passportFor } from "../src/core/contracts/passport";
import { recipeHash } from "../src/core/synth/crucible";
import { requestKey } from "../src/core/synth/route";
import { lowerAndVerify } from "../src/server/verify";
import type { Json } from "../src/core/table";
import type { Mission, Observed } from "./test2-runner";

let pool: SandboxPool | undefined;

export async function runProductMission(m: Mission, transport: OllamaTransport, drafts: number, emit: (b: BuildEventBody) => void, events: BuildEvent[]): Promise<Observed> {
  pool ??= new SandboxPool(1);
  const repo = new Repo(openDatabase(":memory:"));
  const bus = new Bus();
  const hub = new ConnectorHub();
  // One ordered log across every connector: the evidence the score reads.
  const calls: { op: string; args: Record<string, Json> }[] = [];
  const fixtures = new Map<string, FixtureConnector>();
  for (const spec of m.connectors) {
    const fx = new FixtureConnector(spec as unknown as FixtureSpec);
    const write = fx.write.bind(fx);
    fx.write = async (op, args, key) => {
      const r = await write(op, args, key);
      calls.push({ op, args });
      return r;
    };
    fixtures.set(spec.id, fx);
    hub.register(fx);
  }
  const broker = new Broker(repo, pool, bus, hub);
  const builds = new BuildService(repo, bus, hub);
  const scheduler = new Scheduler({ repo, bus, pool, broker, builds, connectors: hub });
  const ops = hub.list().flatMap((c) => c.operations);

  const fileRows = m.files.map((f) => repo.addFile(f.name, f.format, f.text));
  for (const t of m.installed) {
    const ids = Object.values(t.files).map((name) => (fileRows.find((f) => f.name === name) ?? repo.addFile(name, "csv", "")).id);
    const grants = defaultGrants(t.recipe, t.files, ops);
    repo.install({ name: t.name, description: t.description, requestKey: requestKey(t.request), hash: recipeHash(t.recipe), recipe: t.recipe, english: [], passport: passportFor(grants), grants, examples: [], buildId: "seed", fileIds: ids });
  }
  const tools = builds.installedTools();

  const fromServices = await builds.connectorInputs(m.request);
  const result = await runCrucible(m.request, [...m.files.map((f) => ({ name: f.name, format: f.format as never, text: f.text })), ...fromServices], {
    transport,
    emit,
    drafts,
    now: m.now,
    tools,
    operations: hub.connectedOperations(),
    enabled: hub.enabled(),
    provenance: "live",
    lower: (recipe, plan) => lowerAndVerify(recipe, plan).lowered,
    verify: async (recipe, plan, inputs) => lowerAndVerify(recipe, plan, inputs, m.now).checks,
  });
  const route = events.find((e) => e.t === "route.decided") as Extract<BuildEvent, { t: "route.decided" }> | undefined;
  const o: Observed = { outcome: result.outcome, route: result.route, reason: route?.reason ?? result.reason, question: route?.question, missing: route?.missing, permissions: [], files: [], calls: [], duplicateWrites: 0, scheduled: false, modelCalls: result.modelCalls, timeToPreviewMs: result.timeToPreviewMs, agreement: result.winner?.agreement };
  if (result.outcome === "reuse") o.toolName = tools.find((t) => t.toolId === result.reuseToolId)?.name;
  if (!result.winner) return o;

  // Approve exactly what the review showed, through the product's own path.
  const buildId = `b_${randomUUID().slice(0, 8)}`;
  repo.createBuild({ id: buildId, request: m.request, provenance: "live", model: transport.model, fileIds: fileRows.map((f) => f.id), parentTool: result.route === "EXTEND" ? route?.toolId : undefined });
  for (const e of events) repo.appendEvent({ ...e, buildId });
  const review = [...events].reverse().find((e) => e.t === "review.ready") as Extract<BuildEvent, { t: "review.ready" }>;
  const { tool, version } = builds.approve(buildId, { hash: review.hash });
  if (result.route === "EXTEND") o.toolName = m.installed.find((t) => tools.find((x) => x.toolId === tool.id)?.name === t.name)?.name ?? tool.name;
  o.permissions = permissionsOf(version.grants);
  o.scheduled = repo.tool(tool.id)?.schedule?.kind === "interval";

  const committed = () => repo.receipts(tool.id, 10_000).filter((r) => r.status === "committed").length;
  const first = await scheduler.fire(tool.id, "initial", "manual", m.now);
  if (!first) throw new Error("the approved tool could not be run");
  o.files = first.artifacts.map((a) => ({ name: a.name, text: a.text }));
  if (m.repeatEvent) {
    const before = committed();
    await scheduler.fire(tool.id, "initial", "manual", m.now);
    o.duplicateWrites += committed() - before;
  }
  for (const tick of m.ticks) {
    for (const r of tick.replace) fixtures.get(r.connector)?.replace(r.collection, r.value);
    await scheduler.fire(tool.id, tick.eventId, "schedule", tick.at);
    const before = committed();
    await scheduler.fire(tool.id, tick.eventId, "schedule", tick.at);
    o.duplicateWrites += committed() - before;
  }
  o.calls = calls;
  return o;
}
