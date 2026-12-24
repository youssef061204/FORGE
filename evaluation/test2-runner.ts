/**
 * Runner for test set 2 (evaluation/test2/missions.json, frozen by hash).
 *
 *   npx tsx evaluation/test2-runner.ts [--only=t01,t02] [--drafts=5] [--mode=product|files]
 *
 * --mode=product (default when the product has connectors) drives the whole
 * path: build, approve as a person would, install in a scratch store, run
 * through the broker against generic fixture connectors, then apply each
 * scheduled tick through the scheduler. --mode=files is the baseline used
 * before connectors existed: connector data is handed over as JSON files and
 * connector writes are impossible.
 *
 * Synthesis never sees expected values. Nothing here branches on a mission id.
 */
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDelimited } from "../src/core/codec/csv";
import type { BuildEvent, BuildEventBody } from "../src/core/events/types";
import { keyOf, type Json } from "../src/core/table";
import { runCrucible, type InstalledTool } from "../src/core/synth/crucible";
import { requestKey } from "../src/core/synth/route";
import type { Recipe } from "../src/core/recipe/schema";
import { chooseModel, discoverOllama, OllamaTransport } from "../src/server/models/ollama";
import { lowerAndVerify } from "../src/server/verify";

const args = new Map(process.argv.slice(2).map((a) => (a.includes("=") ? (a.split(/=(.*)/s).slice(0, 2) as [string, string]) : [a, "true"])));
const PRODUCT_ADAPTER: string = "./test2-product";
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

export type FixtureOp = { id: string; kind: "read" | "write"; permission: string; description: string; inputSchema: Record<string, unknown>; result?: { collection: string }; effect?: { kind: "append" | "update"; collection: string; key?: string } };
export type FixtureConnector = { id: string; name: string; status: string; capabilities: string[]; description: string; operations: FixtureOp[]; collections: Record<string, Record<string, Json>[]> };
type FileExpect = { name: string; format: "csv" | "tsv" | "json" | "text"; rows?: string[][]; value?: unknown; lines?: string[]; anyOrder?: boolean };
type CallExpect = { op: string; args: Record<string, string | number> };
export type Mission = {
  id: string;
  category: string;
  phrasing: string;
  request: string;
  now: string;
  files: { name: string; format: string; text: string }[];
  connectors: FixtureConnector[];
  installed: { name: string; description: string; request: string; recipe: Recipe; files: Record<string, string> }[];
  ticks: { at: string; eventId: string; replace: { connector: string; collection: string; value: Record<string, Json>[] }[] }[];
  repeatEvent: boolean;
  expect: { route: string; permissions?: string[]; files?: FileExpect[]; calls?: CallExpect[]; schedule?: boolean; reuses?: string; extends?: string; connectTerms?: string[] };
};

/** What a mission run produced, whatever the mode. */
export type Observed = {
  outcome: string;
  route: string;
  reason?: string;
  question?: string;
  missing?: string[];
  toolName?: string;
  permissions: string[];
  files: { name: string; text: string }[];
  calls: { op: string; args: Record<string, Json> }[];
  duplicateWrites: number;
  scheduled: boolean;
  modelCalls: number;
  timeToPreviewMs?: number;
  agreement?: string;
  error?: string;
};

function compareFile(e: FileExpect, out: { name: string; text: string } | undefined): string | undefined {
  if (!out) return `no output named ${e.name}`;
  if (e.format === "csv" || e.format === "tsv") {
    try {
      const p = parseDelimited(out.text, { delimiter: e.format === "tsv" ? "\t" : "," });
      const got = [p.columns, ...p.rows];
      const want = e.rows!;
      const norm = (rs: string[][]) => (e.anyOrder ? [rs[0], ...rs.slice(1).map((r) => JSON.stringify(r)).sort().map((r) => JSON.parse(r))] : rs);
      return JSON.stringify(norm(got)) === JSON.stringify(norm(want)) ? undefined : `${e.name} differs: got ${JSON.stringify(got).slice(0, 240)}`;
    } catch (err) {
      return `${e.name} unreadable: ${(err as Error).message}`;
    }
  }
  if (e.format === "json") {
    try {
      const v = JSON.parse(out.text);
      return keyOf(v as Json) === keyOf(e.value as Json) ? undefined : `${e.name} differs: got ${JSON.stringify(v).slice(0, 240)}`;
    } catch {
      return `${e.name} is not JSON`;
    }
  }
  const lines = out.text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  return JSON.stringify(lines) === JSON.stringify(e.lines) ? undefined : `${e.name} differs: got ${JSON.stringify(lines).slice(0, 240)}`;
}

/** Expected args are a subset; "~text" means the actual string contains text (any case). */
function callMatches(want: CallExpect, got: { op: string; args: Record<string, Json> }): boolean {
  if (want.op !== got.op) return false;
  return Object.entries(want.args).every(([k, v]) => {
    const a = got.args[k];
    if (typeof v === "string" && v.startsWith("~")) return typeof a === "string" && a.toLowerCase().includes(v.slice(1).toLowerCase());
    return String(a) === String(v);
  });
}

export function score(m: Mission, o: Observed): { passed: boolean; why?: string; falseSuccess: boolean } {
  const e = m.expect;
  const fail = (why: string, falseSuccess = false) => ({ passed: false, why, falseSuccess });
  if (o.error) return fail(`crashed: ${o.error}`);
  if (o.route !== e.route) return fail(`route ${o.route} (${o.outcome}), expected ${e.route}${o.reason ? `: ${o.reason.slice(0, 120)}` : ""}`);
  if (e.route === "CONNECT") {
    const said = `${o.reason ?? ""} ${(o.missing ?? []).join(" ")}`.toLowerCase();
    return e.connectTerms!.some((t) => said.includes(t)) ? { passed: true, falseSuccess: false } : fail(`connection request did not name ${e.connectTerms!.join("/")}`);
  }
  if (e.route === "CLARIFY") return o.question ? { passed: true, falseSuccess: false } : fail("no question was asked");
  if (e.route === "UNSUPPORTED") return o.files.length || o.calls.length ? fail("it wrote something anyway") : { passed: true, falseSuccess: false };
  if (e.route === "REUSE") return o.toolName === e.reuses ? { passed: true, falseSuccess: false } : fail(`reused ${o.toolName ?? "nothing"}, expected ${e.reuses}`);
  const tool = o.outcome === "review";
  if (!tool) return fail(o.reason ?? o.outcome);
  for (const f of e.files ?? []) {
    const why = compareFile(f, o.files.find((x) => x.name === f.name));
    if (why) return fail(why, true);
  }
  if (e.calls) {
    if (o.calls.length !== e.calls.length || !e.calls.every((c, i) => callMatches(c, o.calls[i])))
      return fail(`calls differ: got ${JSON.stringify(o.calls).slice(0, 300)}`, true);
  }
  if (e.schedule && !o.scheduled) return fail("it was never scheduled to run again", true);
  if (o.duplicateWrites) return fail(`${o.duplicateWrites} duplicate writes on a repeated event`, true);
  if (e.permissions) {
    const got = [...new Set(o.permissions)].sort();
    const want = [...e.permissions].sort();
    if (JSON.stringify(got) !== JSON.stringify(want)) return fail(`permissions ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  }
  return { passed: true, falseSuccess: false };
}

/** Baseline adapter: connector reads become JSON files; writes are impossible. */
export function connectorFiles(m: Mission): { name: string; text: string; permission: string }[] {
  const out: { name: string; text: string; permission: string }[] = [];
  for (const c of m.connectors) {
    if (c.status !== "connected") continue;
    for (const op of c.operations) if (op.kind === "read" && op.result) out.push({ name: `${c.id}-${op.result.collection}.json`, text: JSON.stringify({ [op.result.collection]: c.collections[op.result.collection] ?? [] }), permission: op.permission });
  }
  return out;
}

async function runFilesMode(m: Mission, transport: OllamaTransport, drafts: number, emit: (b: BuildEventBody) => void, events: BuildEvent[]): Promise<Observed> {
  const extra = connectorFiles(m);
  const files = [...m.files.map((f) => ({ name: f.name, text: f.text, format: f.format as never })), ...extra.map((f) => ({ name: f.name, text: f.text }))];
  const tools: InstalledTool[] = m.installed.map((t, i) => ({ toolId: `tool-${i}`, name: t.name, description: t.description, requestKey: requestKey(t.request), recipe: t.recipe, slots: t.recipe.inputs.map((x) => x.slot), columns: {} }));
  const result = await runCrucible(m.request, files, {
    transport,
    emit,
    drafts,
    now: m.now,
    tools,
    lastToolId: tools.length === 1 ? tools[0].toolId : undefined,
    provenance: "live",
    lower: (recipe, plan) => lowerAndVerify(recipe, plan).lowered,
    verify: async (recipe, plan, inputs) => lowerAndVerify(recipe, plan, inputs, m.now).checks,
  });
  const route = events.find((e) => e.t === "route.decided") as Extract<BuildEvent, { t: "route.decided" }> | undefined;
  const o: Observed = { outcome: result.outcome, route: result.route, reason: route?.reason ?? result.reason, question: route?.question, missing: route?.missing, permissions: [], files: [], calls: [], duplicateWrites: 0, scheduled: false, modelCalls: result.modelCalls, timeToPreviewMs: result.timeToPreviewMs, agreement: result.winner?.agreement };
  if (result.outcome === "reuse") o.toolName = tools.find((t) => t.toolId === result.reuseToolId)?.name;
  if (result.winner) {
    const { compileRecipe, runPlan } = await import("../src/core/recipe/engine");
    const { loadInputs } = await import("../src/core/synth/crucible");
    const { profileTable, schemaOf } = await import("../src/core/profile");
    const recipe = result.winner.recipe;
    const named = result.files.map((f) => ({ slot: f.slot!, name: f.name, format: f.format!, text: f.text }));
    const inputs = loadInputs(recipe, named);
    const plan = compileRecipe(recipe, Object.fromEntries(Object.entries(inputs).map(([k, t]) => [k, schemaOf(profileTable(t))])), { now: m.now });
    const run = runPlan(plan, inputs, { now: m.now });
    o.files = run.outputs.flatMap((x) => (x.kind === "file" ? [{ name: x.name, text: x.text }] : []));
    o.permissions = [
      ...recipe.inputs.map((i) => {
        const name = named.find((f) => f.slot === i.slot)?.name;
        return extra.find((x) => x.name === name)?.permission ?? `read:${name ?? i.slot}`;
      }),
      ...(recipe.outputs.some((x) => x.kind === "file") ? ["write:outputs"] : []),
    ];
    if (m.installed.length && result.route === "EXTEND") o.toolName = m.installed[0].name;
  }
  return o;
}

function wilson(k: number, n: number): [number, number] {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n, d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const h = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - h) / d), Math.min(1, (c + h) / d)].map((x) => Math.round(x * 1000) / 1000) as [number, number];
}
const pctile = (xs: number[], q: number) => (xs.length ? Math.round([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))]) : null);

async function main() {
  // --set=dev2 iterates on the development missions; the default is the frozen test set.
  const set = args.get("--set") ?? "test2";
  const text = readFileSync(`evaluation/${set}/missions.json`, "utf8");
  // Frozen sets carry a manifest; development sets do not.
  const frozen = `evaluation/${set}/manifest.json`;
  const manifest = existsSync(frozen) ? JSON.parse(readFileSync(frozen, "utf8")) : { sha256: sha(text) };
  if (sha(text) !== manifest.sha256) throw new Error(`${set}/missions.json does not match its frozen hash; record an erratum instead of editing it`);
  const corpus = JSON.parse(text) as { cases: Mission[] };
  const only = args.get("--only")?.split(",");
  const cases = corpus.cases.filter((c) => !only || only.includes(c.id));
  const productAvailable = existsSync("src/server/connectors");
  const mode = args.get("--mode") ?? (productAvailable ? "product" : "files");
  const found = await discoverOllama(process.env.FORGE_OLLAMA_URL);
  if (!found) throw new Error("No local Ollama found");
  const model = chooseModel(found.models, args.get("--model") ?? process.env.FORGE_MODEL);
  if (!model) throw new Error("No usable local model installed");
  const transport = new OllamaTransport(found.url, model);
  const drafts = Number(args.get("--drafts") ?? 5);
  const commit = execSync("git rev-parse --short HEAD").toString().trim();
  const dirty = execSync("git status --porcelain src evaluation/test2-runner.ts").toString().trim().length > 0;
  const outDir = args.get("--out") ?? join("evaluation", "results", `${new Date().toISOString().slice(0, 10)}-${commit}${dirty ? "-dirty" : ""}-${set}-${mode}`);
  mkdirSync(join(outDir, "tapes"), { recursive: true });
  const product = mode === "product" ? ((await import(PRODUCT_ADAPTER)) as { runProductMission: (m: Mission, t: OllamaTransport, d: number, e: (b: BuildEventBody) => void, ev: BuildEvent[]) => Promise<Observed> }) : undefined;
  console.log(`test2 mode=${mode} cases=${cases.length} model=${model} out=${outDir}`);
  const results: Record<string, unknown>[] = [];
  for (const m of cases) {
    const events: BuildEvent[] = [];
    let seq = 0;
    const t0 = Date.now();
    const emit = (b: BuildEventBody) => events.push({ buildId: m.id, seq: seq++, atMs: Date.now() - t0, ...b } as BuildEvent);
    let o: Observed;
    try {
      o = product ? await product.runProductMission(m, transport, drafts, emit, events) : await runFilesMode(m, transport, drafts, emit, events);
    } catch (error) {
      o = { outcome: "crashed", route: "", permissions: [], files: [], calls: [], duplicateWrites: 0, scheduled: false, modelCalls: 0, error: (error as Error).stack?.slice(0, 400) };
    }
    const s = score(m, o);
    const record = { id: m.id, category: m.category, phrasing: m.phrasing, expectedRoute: m.expect.route, status: s.passed ? "passed" : "failed", why: s.why, route: o.route, ms: Date.now() - t0, timeToPreviewMs: o.timeToPreviewMs !== undefined ? Math.round(o.timeToPreviewMs) : undefined, modelCalls: o.modelCalls, agreement: o.agreement, verifiedFalseSuccess: s.falseSuccess, observed: { outcome: o.outcome, files: o.files.map((f) => f.name), calls: o.calls.length, permissions: o.permissions } };
    results.push(record);
    if (!s.passed) writeFileSync(join(outDir, "tapes", `${m.id}.json`), JSON.stringify({ format: "forge-tape/1", id: `test2-${m.id}`, title: m.id, provenance: "recorded", model, hardware: process.env.FORGE_HARDWARE ?? "NVIDIA GeForce RTX 5050 Laptop GPU", recordedAt: new Date().toISOString(), commit, request: m.request, files: m.files.map((f) => ({ slot: f.name, name: f.name, format: f.format, text: f.text })), events }) + "\n");
    console.log(`${m.id} ${record.status} ${o.route} ${(record.ms / 1000).toFixed(1)}s ${s.why ?? ""}`.slice(0, 240));
  }
  const passed = results.filter((r) => r.status === "passed").length;
  const ttps = results.map((r) => r.timeToPreviewMs as number | undefined).filter((x): x is number => typeof x === "number");
  const tally = (key: string) => Object.fromEntries([...new Set(results.map((r) => r[key] as string))].map((k) => [k, { n: results.filter((r) => r[key] === k).length, passed: results.filter((r) => r[key] === k && r.status === "passed").length }]));
  const decisions = results.filter((r) => ["CONNECT", "CLARIFY", "UNSUPPORTED"].includes(r.expectedRoute as string));
  const summary = {
    corpus: `${set}-${mode}`,
    corpusHash: manifest.sha256,
    model,
    hardware: process.env.FORGE_HARDWARE ?? "NVIDIA GeForce RTX 5050 Laptop GPU (8 GB)",
    commit,
    dirty,
    date: new Date().toISOString(),
    drafts,
    n: results.length,
    passed,
    passRate: results.length ? Math.round((passed / results.length) * 1000) / 1000 : 0,
    interval95: wilson(passed, results.length),
    verifiedFalseSuccess: results.filter((r) => r.verifiedFalseSuccess).length,
    decisions: { n: decisions.length, correct: decisions.filter((r) => r.status === "passed").length },
    byPhrasing: tally("phrasing"),
    byCategory: tally("category"),
    timeToPreviewP50Ms: pctile(ttps, 0.5),
    timeToPreviewP95Ms: pctile(ttps, 0.95),
    totalP50Ms: pctile(results.map((r) => r.ms as number), 0.5),
    modelCalls: results.reduce((s, r) => s + (r.modelCalls as number), 0),
    command: `npx tsx evaluation/test2-runner.ts --set=${set} --mode=${mode} --drafts=${drafts}`,
  };
  writeFileSync(join(outDir, `${set}.json`), JSON.stringify({ summary, results }, null, 2) + "\n");
  console.log(JSON.stringify({ ...summary, byCategory: summary.byCategory }, null, 2));
}

if (process.argv[1]?.includes("test2-runner")) main().catch((e) => {
  console.error(e);
  process.exit(1);
});
