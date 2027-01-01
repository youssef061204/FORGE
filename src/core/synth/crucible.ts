/**
 * The Crucible: synthesis that works on a small local model. Reliability comes
 * from the system around the model: profile the data without a model, route
 * by rule, draft K candidates, gate them, run them on real data and host-made
 * variants, check properties, cluster by behavior, ask when two readings
 * disagree, repair from structured diagnostics, and preview the winner with
 * lineage. Every stage emits events, so the pipeline is also the show.
 */
import { decode, formatFromName, sniffFormat, type Format } from "../codec";
import type { CapabilityId } from "../contracts/capabilities";
import { defaultGrants, passportFor } from "../contracts/passport";
import type { AmbiguityOption, BuildEventBody, Counterexample, Example, FilePreview, PreviewTable, StepPreview } from "../events/types";
import { digest } from "../hash";
import { profileTable, schemaOf, type TableProfile } from "../profile";
import { RecipeError, formatDiagnostic, type Diagnostic } from "../recipe/diagnostics";
import { compileRecipe, runPlan, RecipeRuntimeError, type Plan } from "../recipe/engine";
import { englishRecipe } from "../recipe/english";
import { RECIPE_VERSION, type Recipe } from "../recipe/schema";
import { keyOf, type Table } from "../table";
import { behave, clusterize, decide, distinguishing, fingerprint, settled, type Behavior, type Group, type Member } from "../verify/cluster";
import { checkProperties } from "../verify/properties";
import { fuzzInputs, clockVariants, makeVariants, type Inputs } from "../verify/variants";
import { EXEMPLARS, type Exemplar } from "./exemplars";
import { parseRecipeText, extractJson } from "./normalize";
import { alignShapes } from "./align";
import { draftSystem, INTENT_SCHEMA, OUTPUT_SHAPES, type OutputShape, INTENT_SYSTEM, draftPrompt, exemplarBlock, intentPrompt, repairPrompt, type DraftContext } from "./prompt";
import { changesTool, decideRoute, findExtendTarget, requestKey } from "./route";
import { allowedSteps, readIntent } from "./intent";
import { findReusable } from "./reuse";
import { repairDraft, repairFrom, type Repaired } from "./repair";
import { repairIdioms } from "./idioms";
import { repairByWording } from "./wording";
import { findCounterexamples } from "../verify/counterexamples";
import { recipeJsonSchema } from "../recipe/schema";
import { parseExpr } from "../recipe/expr";
import { actionSpec, type ConnectorOperation } from "../contracts/connector";
import { firstError } from "../contracts/json-schema";
import { parseSchedule, type Schedule } from "./schedule";
import { Retriever } from "./similarity";
import { AbortedError, type ModelTransport } from "./transport";

/** source: the connector read that produced this file (set by the host, never the model). */
export type InputFile = { slot?: string; name: string; format?: Format; text: string; source?: string };
export type InstalledTool = { toolId: string; name: string; description: string; requestKey: string; recipe: Recipe; slots: string[]; columns: Record<string, string[]> };
export type AmbiguityAnswer = { cluster: string } | undefined;

export type CrucibleOptions = {
  transport: ModelTransport;
  emit: (body: BuildEventBody) => void;
  now?: string;
  drafts?: number;
  budgetMs?: number;
  concurrency?: number;
  maxRepairs?: number;
  /** Finish every draft even when three already agree. Used to collect drafts for study. */
  exhaustive?: boolean;
  exemplars?: Exemplar[];
  tools?: InstalledTool[];
  lastToolId?: string;
  examples?: Example[];
  enabled?: Partial<Record<CapabilityId, boolean>>;
  /** Connected connector operations: reads label grants; writes become actions drafts may use. */
  operations?: ConnectorOperation[];
  /** Ask the person which result they meant. Without it the larger cluster wins. */
  ask?: (question: { options: AmbiguityOption[] }) => Promise<AmbiguityAnswer>;
  /** Extra checks the host can run (e.g. emitted-TypeScript differential). */
  verify?: (recipe: Recipe, plan: Plan, inputs: Inputs[]) => Promise<{ kind: "differential" | "replay"; name: string; passed: boolean; detail?: string }[]>;
  lower?: (recipe: Recipe, plan: Plan) => { irHash?: string; ir?: unknown; typescript?: string } | undefined;
  signal?: AbortSignal;
  /** "live" only when a model really generates right now. */
  provenance?: "live" | "recorded" | "scripted";
  hardware?: string;
};

export type Candidate = {
  id: string;
  attempt: number;
  parent?: string;
  temperature: number;
  seed: number;
  text: string;
  recipe?: Recipe;
  plan?: Plan;
  diagnostics?: Diagnostic[];
  stage?: string;
  behaviors?: Behavior[];
  fingerprint?: string;
  executed: boolean;
  shapeMismatch?: boolean;
  emptyOnReal?: boolean;
  ignoresColumn?: boolean;
};

export type CrucibleResult = {
  outcome: "review" | "failed" | "connect" | "clarify" | "unsupported" | "reuse" | "cancelled";
  route: string;
  winner?: { recipe: Recipe; plan: Plan; hash: string; title: string; description: string; english: string[]; agreement: string };
  reuseToolId?: string;
  candidates: Candidate[];
  clusters: Group[];
  modelCalls: number;
  examples: Example[];
  timeToPreviewMs?: number;
  ms: number;
  tables: Record<string, Table>;
  files: InputFile[];
  intent?: { title: string; restatement: string; needs: CapabilityId[]; outputs: string[] };
  ambiguity?: { asked: boolean; chosen?: string };
  reason?: string;
  /** Proposed by rule from the request; approved with the tool. */
  schedule?: Schedule;
};

const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

const clip = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max + 1).replace(/[\s,;:]+\S*$/, ""));

/** A tool's name. One word ("needs", "email.send", a file name) is the model echoing its form, so the request names the tool instead. */
export function toolTitle(proposed: unknown, request: string): string {
  const title = typeof proposed === "string" ? proposed.trim().replace(/\.$/, "") : "";
  if (/\s/.test(title)) return clip(title, 60);
  return clip(request.trim().split(/[.!?](?:\s|$)/)[0], 60) || "Tool";
}

export function slotName(fileName: string, taken: Set<string>): string {
  let base = fileName.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  if (!/^[A-Za-z]/.test(base)) base = "file_" + base;
  base = base.slice(0, 28) || "file";
  let name = base;
  let n = 2;
  while (taken.has(name)) name = `${base}_${n++}`;
  taken.add(name);
  return name;
}

export function previewTable(t: Table, limit = 200, lin?: number[][]): PreviewTable {
  return { columns: t.columns, rows: t.rows.slice(0, limit), total: t.rows.length, ...(lin ? { lineage: lin.slice(0, limit) } : {}) };
}

/** What a review shows: each step on the real files, and what comes out. */
export function previewOf(id: string, provisional: boolean, recipe: Recipe, plan: Plan, inputs: Record<string, Table>, now: string): Extract<BuildEventBody, { t: "preview.ready" }> {
  const r = runPlan(plan, inputs, { instrument: true, now });
  const english = englishRecipe(recipe, (s) => inputs[s]?.columns ?? []).map((l) => l.text);
  const steps: StepPreview[] = (r.snapshots ?? []).map((s) => ({
    index: s.index,
    op: s.op,
    english: english[recipe.inputs.length + s.index] ?? s.op,
    rowsIn: s.rowsIn,
    rowsOut: s.rowsOut,
    columns: s.columns,
    added: s.added,
    removed: s.removed,
    sample: s.sample.slice(0, 50),
    sampleLineage: s.sampleLineage?.slice(0, 50),
  }));
  const outputs: FilePreview[] = r.outputs
    .filter((o) => o.kind === "file")
    .map((o) => {
      const f = o as Extract<typeof o, { kind: "file" }>;
      return { name: f.name, format: f.format, bytes: f.bytes, text: f.text.slice(0, 65536), table: previewTable(f.table, 200, f.table.lin) };
    });
  for (const o of r.outputs)
    if (o.kind === "view")
      outputs.push({ name: `view:${o.output.type}`, format: "view", bytes: 0, text: JSON.stringify(o.output), table: previewTable(o.table, 200, o.table.lin) });
    else if (o.kind === "action") {
      // Proposed calls, one row each: shown before approval, made only by the broker after it.
      const cols = [...new Set(o.calls.flatMap((x) => Object.keys(x.args)))];
      const lin = o.calls.map((x) => x.lineage ?? []);
      outputs.push({ name: o.name, format: "action", bytes: 0, text: o.text.slice(0, 65536), table: previewTable({ columns: cols, rows: o.calls.map((x) => x.args) }, 200, lin) });
    }
  return {
    t: "preview.ready",
    candidate: id,
    provisional,
    recipe: recipe,
    english,
    outputs,
    steps,
    inputs: Object.fromEntries(Object.entries(inputs).map(([k, t]) => [k, previewTable(t, 200)])),
    offsets: r.offsets,
  };
}

export function recipeHash(recipe: Recipe, irHash?: string): string {
  return digest({ recipe, language: RECIPE_VERSION, ir: irHash ?? null });
}

/** Decode one input, honoring a recipe's JSON path when it gives one. */
export function loadInputs(recipe: Recipe | undefined, files: Required<Pick<InputFile, "slot" | "name" | "format" | "text">>[]): Inputs {
  const out: Inputs = {};
  for (const f of files) {
    const spec = recipe?.inputs.find((i) => i.slot === f.slot);
    const path = spec?.path ? spec.path.split(".").filter(Boolean) : undefined;
    out[f.slot] = decode(f.text, (spec?.format ?? f.format) as Format, path ? { tablePath: path } : {}).table;
  }
  return out;
}

function matchesExample(plan: Plan, example: Example, now?: string): boolean {
  const inputs: Inputs = Object.fromEntries(Object.entries(example.input).map(([k, t]) => [k, { columns: t.columns, rows: t.rows }]));
  try {
    const r = runPlan(plan, inputs, { now });
    const out = r.outputs.find((o) => o.kind === "file" && o.name === example.output);
    if (!out || out.kind !== "file") return false;
    const actual = out.value !== undefined ? out.value : out.table.rows.map((row) => Object.fromEntries(out.table.columns.map((c) => [c, row[c] ?? null])));
    return keyOf(actual as never) === keyOf(example.expected as never);
  } catch {
    return false;
  }
}

export async function runCrucible(request: string, rawFiles: InputFile[], options: CrucibleOptions): Promise<CrucibleResult> {
  const started = clock();
  const emit = options.emit;
  const K = options.drafts ?? 5;
  const budgetMs = options.budgetMs ?? 150_000;
  const now = options.now ?? new Date().toISOString();
  const examples = [...(options.examples ?? [])];
  let modelCalls = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let modelMs = 0;
  const stats = () => emit({ t: "model.stats", calls: modelCalls, promptTokens, completionTokens, ms: Math.round(modelMs) });

  // ---- inputs and profiles (no model) -----------------------------------
  const taken = new Set<string>();
  const files = rawFiles.map((f) => ({
    slot: f.slot ?? slotName(f.name, taken),
    name: f.name,
    format: (f.format ?? formatFromName(f.name) ?? sniffFormat(f.text)) as Format,
    text: f.text,
    source: f.source,
  }));
  const operations = options.operations ?? [];
  const writeOps = operations.filter((o) => o.kind === "write");
  const specs = writeOps.map(actionSpec);
  const compileOpts = { now, actions: specs };
  files.forEach((f) => taken.add(f.slot));
  emit({
    t: "build.started",
    request,
    provenance: options.provenance ?? options.transport.provenance,
    model: options.transport.model,
    hardware: options.hardware,
    inputs: files.map((f) => ({ slot: f.slot, name: f.name, format: f.format, rows: 0, bytes: new TextEncoder().encode(f.text).length })),
    drafts: K,
    budgetMs,
  });
  const tables: Record<string, Table> = {};
  const profiles: Record<string, TableProfile> = {};
  for (const f of files) {
    try {
      tables[f.slot] = decode(f.text, f.format).table;
    } catch (error) {
      emit({ t: "build.failed", stage: "understand", reason: `${f.name} could not be read: ${error instanceof Error ? error.message : "unknown format"}`, suggestions: ["Check that the file is CSV, TSV, JSON or plain text", "Try saving it again from the app that made it"] });
      emit({ t: "build.ended", outcome: "failed", ms: Math.round(clock() - started) });
      return { outcome: "failed", route: "SYNTHESIZE", candidates: [], clusters: [], modelCalls, examples, ms: clock() - started, tables, files, reason: "unreadable input" };
    }
    profiles[f.slot] = profileTable(tables[f.slot]);
    emit({ t: "profile.ready", slot: f.slot, name: f.name, rows: profiles[f.slot].rows, columns: profiles[f.slot].columns, sample: tables[f.slot].rows.slice(0, 8) });
  }
  const end = (outcome: CrucibleResult["outcome"], extra: Partial<CrucibleResult> = {}): CrucibleResult => {
    stats();
    emit({ t: "build.ended", outcome, ms: Math.round(clock() - started) });
    return { outcome, route: extra.route ?? "SYNTHESIZE", candidates: [], clusters: [], modelCalls, examples, ms: clock() - started, tables, files, ...extra };
  };

  // ---- exact reuse needs no model ---------------------------------------
  const tools = options.tools ?? [];
  const typed = readIntent(request, { files: files.length });
  const vocabulary = new Set<string>();
  for (const t of Object.values(tables)) {
    for (const c of t.columns) for (const w of c.toLowerCase().split(/[^a-z]+/)) vocabulary.add(w);
    for (const r of t.rows.slice(0, 500)) for (const v of Object.values(r)) if (typeof v === "string" && v.length <= 24) vocabulary.add(v.toLowerCase());
  }
  const key = requestKey(request);
  const exact = tools.find(
    (t) => t.requestKey === key && (files.length === 0 || t.slots.every((s) => files.some((f) => f.slot === s && t.columns[s]?.every((c) => tables[f.slot].columns.includes(c))))),
  );
  const reuse = exact ?? (changesTool(request) ? undefined : findReusable(request, tools.map((t) => ({ ...t, request: t.requestKey })), files.map((f) => f.name)));
  if (reuse) {
    const decision = decideRoute({ request, modelNeeds: [], feasible: true, missing: "", files: files.length, enabled: options.enabled, reuse: { toolId: reuse.toolId, name: reuse.name } });
    emit({ t: "route.decided", route: decision.route, reason: decision.reason, toolId: decision.toolId, missing: decision.missing });
    if (decision.route === "REUSE") return end("reuse", { route: "REUSE", reuseToolId: reuse.toolId });
  }

  // ---- intent ------------------------------------------------------------
  const intentStarted = clock();
  let intent = { title: toolTitle(undefined, request), restatement: request, outputs: [] as string[], needs: [] as CapabilityId[], feasible: true, missing: "", question: "" };
  const intentShapes: Record<string, OutputShape> = {};
  try {
    modelCalls++;
    const res = await options.transport.generate({
      purpose: "intent",
      system: INTENT_SYSTEM,
      prompt: intentPrompt(request, files.map((f) => ({ slot: f.slot, name: f.name, columns: tables[f.slot].columns })), tools.map((t) => ({ name: t.name, description: t.description }))),
      schema: INTENT_SCHEMA,
      temperature: 0,
      seed: 1,
      maxTokens: 300,
      signal: options.signal,
    });
    promptTokens += res.promptTokens;
    completionTokens += res.completionTokens;
    modelMs += res.ms;
    const parsed = extractJson(res.text) as Partial<Omit<typeof intent, "outputs">> & { outputs?: unknown[] };
    for (const o of parsed.outputs ?? [])
      if (o && typeof o === "object" && typeof (o as { name?: unknown }).name === "string" && OUTPUT_SHAPES.includes((o as { shape: OutputShape }).shape))
        intentShapes[(o as { name: string }).name.toLowerCase()] = (o as { shape: OutputShape }).shape;
    intent = {
      title: toolTitle(parsed.title, request),
      restatement: typeof parsed.restatement === "string" && parsed.restatement.trim() ? parsed.restatement.trim().slice(0, 300) : request,
      outputs: Array.isArray(parsed.outputs) ? parsed.outputs.map((o) => (typeof o === "string" ? o : (o as { name?: string })?.name)).filter((o): o is string => typeof o === "string").slice(0, 8) : [],
      needs: Array.isArray(parsed.needs) ? (parsed.needs.filter((n) => typeof n === "string") as CapabilityId[]) : [],
      feasible: parsed.feasible !== false,
      missing: typeof parsed.missing === "string" ? parsed.missing : "",
      question: typeof (parsed as { question?: unknown }).question === "string" ? ((parsed as { question: string }).question.trim().slice(0, 200)) : "",
    };
  } catch (error) {
    if (error instanceof AbortedError || options.signal?.aborted) return end("cancelled");
    // The intent call is advisory; routing rules still apply without it.
  }
  emit({ t: "intent.ready", title: intent.title, restatement: intent.restatement, outputs: intent.outputs, needs: intent.needs, ms: Math.round(clock() - intentStarted) });

  const extend = findExtendTarget(request, tools.map((t) => ({ toolId: t.toolId, name: t.name })), options.lastToolId);
  const decision = decideRoute({
    request,
    modelNeeds: intent.needs,
    feasible: intent.feasible,
    missing: intent.missing,
    files: files.length || (extend ? 1 : 0),
    enabled: options.enabled,
    extend,
    question: intent.question,
    vocabulary,
  });
  emit({ t: "route.decided", route: decision.route, reason: decision.reason, missing: decision.missing, toolId: decision.toolId, question: decision.question });
  if (decision.route === "CONNECT") return end("connect", { route: "CONNECT", intent, reason: decision.reason });
  if (decision.route === "UNSUPPORTED") return end("unsupported", { route: "UNSUPPORTED", intent, reason: decision.reason });
  if (decision.route === "CLARIFY") return end("clarify", { route: "CLARIFY", intent, reason: decision.question });

  const base = decision.route === "EXTEND" ? tools.find((t) => t.toolId === decision.toolId) : undefined;
  if (base && files.length === 0)
    emit({ t: "build.failed", stage: "understand", reason: `Attach the file ${base.name} works on so FORGE can test the new version against it.`, suggestions: [] });

  // ---- drafting ------------------------------------------------------------
  const allowed = allowedSteps(request, typed, {
    count: files.length,
    text: files.some((f) => f.format === "text"),
    lists: Object.values(tables).some((t) => t.rows.slice(0, 50).some((r) => Object.values(r).some((v) => Array.isArray(v)))),
  });
  const steps = [...new Set([...allowed, ...(base?.recipe.steps.map((s) => s.op) ?? [])])];
  // An example with a step this request can't use would only mislead.
  const usable = (options.exemplars ?? EXEMPLARS).filter((e) => e.recipe.steps.every((s) => steps.includes(s.op)) && (specs.length || e.recipe.outputs.every((o) => o.kind !== "action")));
  const exemplarPool = usable.length >= 3 ? usable : (options.exemplars ?? EXEMPLARS);
  const retriever = new Retriever(exemplarPool, (e) => `${e.request} ${e.recipe.steps.map((s) => s.op).join(" ")}`);
  const columnText = Object.values(tables).flatMap((t) => t.columns).join(" ");
  const chosen = retriever.top(`${request} ${columnText}`, 3);
  const exemplarProfiles = (ex: Exemplar) => {
    const p: Record<string, TableProfile> = {};
    for (const [slot, f] of Object.entries(ex.files)) {
      try {
        p[slot] = profileTable(decode(f.text, (ex.recipe.inputs.find((i) => i.slot === slot)?.format ?? formatFromName(f.name) ?? "text") as Format).table);
      } catch {
        /* exemplar files are tested elsewhere */
      }
    }
    return p;
  };
  const draftCtx: DraftContext = {
    request,
    inputs: files.map((f) => ({ slot: f.slot, name: f.name, format: f.format, profile: profiles[f.slot], sample: tables[f.slot].rows })),
    exemplars: chosen.map((e) => exemplarBlock(e, exemplarProfiles(e))),
    now: typed.clock ? now : undefined,
    base: base?.recipe,
    actions: specs,
    examples: examples.map((e) => `For input ${JSON.stringify(Object.fromEntries(Object.entries(e.input).map(([k, t]) => [k, t.rows])))} the file ${e.output} must be ${JSON.stringify(e.expected)}`),
  };
  const prompt = draftPrompt(draftCtx);
  const system = draftSystem(steps);
  const schema = recipeJsonSchema(files.map((f) => f.slot), specs.map((a) => a.op), { steps, maxSteps: Math.max(9, (base?.recipe.steps.length ?? 0) + 3) });
  const inputNames = files.map((f) => f.name);
  const realInputs: Inputs = { ...tables };
  const variants = [...makeVariants(realInputs), ...clockVariants(realInputs, now, typed.clock), ...fuzzInputs(realInputs)];
  const temps = [0.2, 0.6, 0.8, 0.9, 1.0, 0.7, 0.5, 0.95];
  const candidates: Candidate[] = [];
  const members: Member[] = [];
  let repairs = 0;
  const maxRepairs = options.maxRepairs ?? Math.max(2, Math.ceil(K / 2));
  const controller = new AbortController();
  const outer = options.signal;
  const onOuterAbort = () => controller.abort();
  outer?.addEventListener("abort", onOuterAbort);
  const deadline = setTimeout(() => controller.abort(), budgetMs);
  let firstPreviewAt: number | undefined;
  let provisionalShown = false;
  let groups: Group[] = [];

  const flushers = new Map<string, { buf: string; at: number }>();
  const delta = (id: string, text: string) => {
    const f = flushers.get(id) ?? { buf: "", at: clock() };
    f.buf += text;
    if (f.buf.length >= 48 || clock() - f.at > 60) {
      emit({ t: "candidate.delta", id, text: f.buf });
      f.buf = "";
      f.at = clock();
    }
    flushers.set(id, f);
  };
  const flush = (id: string) => {
    const f = flushers.get(id);
    if (f?.buf) emit({ t: "candidate.delta", id, text: f.buf });
    flushers.delete(id);
  };

  const reject = (c: Candidate, stage: Candidate["stage"] & string, diagnostics: Diagnostic[], hint?: string) => {
    c.stage = stage;
    c.diagnostics = diagnostics;
    const d = diagnostics[0];
    emit({
      t: "candidate.rejected",
      id: c.id,
      stage: stage as never,
      reason: d ? formatDiagnostic(d) : stage,
      where: d?.where,
      hint: hint ?? d?.hint,
    });
  };

  const evaluate = (c: Candidate): boolean => {
    const parsed = parseRecipeText(c.text);
    if (!parsed.ok) {
      reject(c, "schema", parsed.diagnostics);
      return false;
    }
    c.recipe = parsed.recipe;
    // Only FORGE binds a slot to a service; a connector read is a plain list of rows.
    for (const i of c.recipe.inputs) {
      delete i.source;
      if (files.find((f) => f.slot === i.slot)?.source) delete i.path;
    }
    // Host repair: a trailing derive that spells out an operation ("op"/"action"/"args"
    // columns) is the model restating its action output; the output already says it.
    while (c.recipe.outputs.some((o) => o.kind === "action")) {
      const last = c.recipe.steps.at(-1);
      if (last?.op === "derive" && Object.keys(last.set).some((k) => /^(op|action|operation|service|args)$/i.test(k))) c.recipe.steps.pop();
      else break;
    }
    // Least privilege: a tool that acts on a service writes no file the request didn't name.
    if (c.recipe.outputs.some((o) => o.kind === "action")) {
      const named = new Set([...request.matchAll(/[\w][\w.-]*\.(?:csv|tsv|json|txt|text|md|log)\b/gi)].map((m) => m[0].toLowerCase()));
      const kept = c.recipe.outputs.filter((o) => o.kind !== "file" || named.has(o.name.toLowerCase()));
      if (kept.length) c.recipe.outputs = kept;
    }
    const say = (recipe: Recipe) => emit({ t: "candidate.parsed", id: c.id, recipe, english: englishRecipe(recipe, (s) => tables[s]?.columns ?? []).map((l) => l.text) });
    const applied = (notes: string[]) => {
      for (const note of notes) emit({ t: "check.result", id: c.id, kind: "property", name: "Host repair", passed: true, detail: note });
    };
    // The file decides its own format; a draft that misnames it is not wrong about anything else.
    for (const spec of c.recipe.inputs) {
      const file = files.find((f) => f.slot === spec.slot);
      if (!file || spec.format === file.format) continue;
      try {
        loadInputs({ ...c.recipe, inputs: [spec] }, [file]);
      } catch {
        spec.format = file.format;
        delete spec.path;
      }
    }
    say(c.recipe);
    const spelled = repairIdioms(c.recipe, { request, tables });
    const fixed = repairDraft(spelled.recipe, { request, intent: typed, tables, actions: specs.map((a) => a.op) });
    const worded = repairByWording(fixed.recipe, { request, intent: typed, tables, now });
    let draft: Recipe = worded.recipe;
    let inputs: Inputs;
    try {
      inputs = loadInputs(c.recipe, files);
    } catch (error) {
      reject(c, "type", [{ code: "INPUT", where: "inputs", message: error instanceof Error ? error.message : "input could not be read" }]);
      return false;
    }
    const schemas = Object.fromEntries(Object.entries(inputs).map(([k, t]) => [k, schemaOf(profileTable(t))]));
    // Compile and try the draft, applying at most a few single-reading corrections.
    const notes = [...spelled.notes, ...fixed.notes, ...worded.notes];
    for (let round = 0; ; round++) {
      let problem: { stage: string; diagnostics: Diagnostic[] };
      try {
        c.plan = compileRecipe(draft, schemas, compileOpts);
        runPlan(c.plan, inputs, { now });
        break;
      } catch (error) {
        if (error instanceof RecipeError) problem = { stage: error.diagnostics[0]?.code === "PARSE" ? "parse" : "type", diagnostics: error.diagnostics };
        else if (error instanceof RecipeRuntimeError)
          problem = { stage: error.code.endsWith("BUDGET") ? "budget" : "runtime", diagnostics: [{ code: error.code, where: error.step >= 0 ? `steps[${error.step}]` : "outputs", step: error.step >= 0 ? error.step : undefined, message: error.message.replace(/^step \d+: /, "") }] };
        else throw error;
      }
      const next: Repaired | undefined = round < 5 ? repairFrom(draft, problem.diagnostics[0], tables, typed) : undefined;
      if (!next || JSON.stringify(next.recipe) === JSON.stringify(draft)) {
        c.recipe = draft;
        applied(notes);
        reject(c, problem.stage, problem.diagnostics);
        return false;
      }
      draft = next.recipe;
      notes.push(...next.notes);
    }
    c.recipe = draft;
    if (notes.length) {
      applied(notes);
      say(draft);
    }
    if (!c.plan || !c.recipe) return false;
    const aligned = alignShapes(c.recipe, c.plan, intentShapes);
    if (aligned.notes.length) {
      c.recipe = aligned.recipe;
      c.plan = compileRecipe(aligned.recipe, schemas, compileOpts);
      for (const note of aligned.notes) emit({ t: "check.result", id: c.id, kind: "property", name: "Host repair: output shape", passed: true, detail: note });
      emit({ t: "candidate.parsed", id: c.id, recipe: aligned.recipe, english: englishRecipe(aligned.recipe, (s) => tables[s]?.columns ?? []).map((l) => l.text) });
    }
    const recipe = c.recipe;
    for (const ex of examples)
      if (!matchesExample(c.plan, ex, now)) {
        reject(c, "example", [{ code: "EXAMPLE", where: "outputs", message: `does not reproduce the confirmed example for ${ex.output}` }], "make the result match the confirmed example exactly");
        return false;
      }
    const props = checkProperties({ request, recipe, plan: c.plan, inputs, inputNames, profiles, variants, now, intentShapes });
    const attempts = findCounterexamples({ request, intent: typed, recipe, plan: c.plan, inputs, now });
    props.push(...attempts);
    // Every proposed call on the real data must satisfy the operation's own schema.
    try {
      const real = runPlan(c.plan, inputs, { now, workLimit: 2_000_000 });
      for (const o of real.outputs) {
        if (o.kind !== "action") continue;
        const op = writeOps.find((w) => w.id === o.op);
        const bad = op ? o.calls.map((call) => firstError(op.inputSchema, call.args)).find((x) => x) : undefined;
        props.push({ name: `Calls to ${o.op} are well formed`, passed: !bad, fatal: true, detail: bad ? `a call has ${bad}` : `${o.calls.length} calls on your data`, hint: bad ? `every call must give ${op!.inputSchema.required ? (op!.inputSchema.required as string[]).join(", ") : "its arguments"} as text` : undefined });
        // A record is chosen by data: an id argument that is a fixed value picks no real row.
        const spec = recipe.outputs.find((x) => x.kind === "action" && x.op === o.op) as Extract<typeof recipe.outputs[number], { kind: "action" }> | undefined;
        const fixedId = spec && Object.entries(spec.args).find(([k, v]) => /^(id|\w+_id|key|uid)$/i.test(k) && (() => {
          try {
            return parseExpr(v).k === "lit";
          } catch {
            return false;
          }
        })());
        if (fixedId) props.push({ name: `Calls to ${o.op} pick records from the data`, passed: false, fatal: true, detail: `"${fixedId[0]}" is the fixed value ${fixedId[1]}`, hint: `set "${fixedId[0]}" to the column that holds each record's id, for example "${fixedId[0]}": "id"` });
        // Identical calls mean the draft ignored its rows.
        if (o.calls.length > 1 && new Set(o.calls.map((x) => JSON.stringify(x.args))).size === 1)
          props.push({ name: `Calls to ${o.op} use each row`, passed: false, fatal: true, detail: `all ${o.calls.length} calls are identical`, hint: "build each argument from the row's own columns, for example concat('Flight ', code)" });
      }
    } catch {
      /* runtime errors are reported by the run itself */
    }
    for (const p of props) emit({ t: "check.result", id: c.id, kind: "property", name: p.name, passed: p.passed, detail: p.detail, ...("example" in p && p.example ? { example: p.example as Counterexample } : {}) });
    // A shape disagreement with the intent reading is worth a repair while
    // the budget lasts; after that the candidate stays, ranked lower.
    const shapeMiss = props.find((p) => !p.passed && p.name.startsWith("Shape matches"));
    if (shapeMiss) c.shapeMismatch = true;
    if (props.some((p) => !p.passed && p.name.endsWith("has rows on your data"))) c.emptyOnReal = true;
    const ignored = attempts.find((p) => !p.passed && !p.fatal);
    if (ignored) c.ignoresColumn = true;
    const soft = repairs < maxRepairs && c.attempt < 3 ? (shapeMiss ?? ignored) : undefined;
    const fatal = props.find((p) => !p.passed && p.fatal) ?? soft;
    if (fatal) {
      reject(c, "property", [{ code: "PROPERTY", where: "", message: `${fatal.name}: ${fatal.detail ?? "failed"}`, hint: fatal.hint }], fatal.hint);
      return false;
    }
    const t0 = clock();
    const behaviors: Behavior[] = [{ variant: "real", ...behave(c.plan, inputs, now) }];
    for (const v of variants) {
      // Variants were made from the auto-decoded tables; re-decode only when a path differs.
      behaviors.push({ variant: v.id, ...behave(c.plan, v.inputs, v.now ?? now) });
    }
    c.behaviors = behaviors;
    c.fingerprint = fingerprint(behaviors);
    c.executed = true;
    emit({ t: "candidate.executed", id: c.id, fingerprint: c.fingerprint, ms: Math.round(clock() - t0), outputs: recipe.outputs.filter((o) => o.kind === "file").map((o) => (o as { name: string }).name) });
    return true;
  };

  const preview = (c: Candidate, provisional: boolean) => {
    emit(previewOf(c.id, provisional, c.recipe!, c.plan!, loadInputs(c.recipe, files), now));
    if (firstPreviewAt === undefined) firstPreviewAt = clock() - started;
  };

  const runOne = async (index: number, parent?: Candidate, problems?: string[]): Promise<void> => {
    if (controller.signal.aborted) return;
    const id = parent ? `${parent.id}r${parent.attempt}` : `d${index + 1}`;
    const c: Candidate = { id, attempt: parent ? parent.attempt + 1 : 1, parent: parent?.id, temperature: parent ? 0.5 : temps[index % temps.length], seed: parent ? parent.seed + 1000 : index + 1, text: "", executed: false };
    candidates.push(c);
    emit({ t: "candidate.started", id, temperature: c.temperature, seed: c.seed, parent: c.parent, attempt: c.attempt });
    try {
      modelCalls++;
      const res = await options.transport.generate({
        purpose: parent ? "repair" : "draft",
        system,
        prompt: parent ? repairPrompt(draftCtx, parent.text, problems ?? []) : prompt,
        schema,
        temperature: c.temperature,
        seed: c.seed,
        maxTokens: 900,
        signal: controller.signal,
        onDelta: (text) => delta(id, text),
      });
      promptTokens += res.promptTokens;
      completionTokens += res.completionTokens;
      modelMs += res.ms;
      c.text = res.text;
    } catch (error) {
      flush(id);
      if (error instanceof AbortedError || controller.signal.aborted) {
        c.stage = "stopped";
        emit({ t: "candidate.rejected", id, stage: "budget", reason: settled(groups) ? "not needed: three drafts already agree" : "stopped at the time budget" });
        return;
      }
      reject(c, "schema", [{ code: "MODEL", where: "", message: error instanceof Error ? error.message : "the model did not answer" }]);
      return;
    }
    flush(id);
    const ok = evaluate(c);
    if (!ok && c.diagnostics && repairs < maxRepairs && c.attempt < 3 && !controller.signal.aborted && c.stage !== "example") {
      repairs++;
      const problems2 = c.diagnostics.slice(0, 3).map((d) => formatDiagnostic(d) + (d.expr ? ` in \`${d.expr}\`` : ""));
      await runOne(index, c, problems2);
      return;
    }
    if (!ok) return;
    members.push({ id: c.id, fingerprint: c.fingerprint!, behaviors: c.behaviors! });
    groups = clusterize(members);
    if (!provisionalShown) {
      provisionalShown = true;
      preview(c, true);
    }
    // Early exit counts only drafts that produce something on the real data:
    // three drafts agreeing on an empty result is not evidence of anything.
    const productive = members.filter((m) => !candidates.find((x) => x.id === m.id)?.emptyOnReal);
    if (!options.exhaustive && settled(clusterize(productive))) controller.abort();
  };

  const concurrency = Math.max(1, Math.min(options.concurrency ?? 2, K));
  let next = 0;
  const worker = async () => {
    while (next < K && !controller.signal.aborted) {
      const i = next++;
      await runOne(i);
    }
  };
  try {
    await Promise.all(Array.from({ length: concurrency }, worker));
  } finally {
    clearTimeout(deadline);
    outer?.removeEventListener("abort", onOuterAbort);
  }
  if (outer?.aborted) return end("cancelled", { route: decision.route, candidates });

  // ---- consensus -----------------------------------------------------------
  groups = clusterize(members);
  // Prefer behavior that agrees with the separate intent reading of the output shape.
  // and that produces something on the user's data. Size breaks ties.
  const rep0 = (g: Group) => candidates.find((c) => c.id === g.members[0]);
  const merit = (g: Group) => (rep0(g)?.shapeMismatch ? 0 : 4) + (rep0(g)?.ignoresColumn ? 0 : 2) + (rep0(g)?.emptyOnReal ? 0 : 1);
  groups = [...groups].sort((a, b) => merit(b) - merit(a) || b.members.length - a.members.length);
  const attempted = candidates.filter((c) => !c.parent && c.stage !== "stopped").length;
  const verdict = decide(groups);
  const label = (g?: Group) => (g ? `${g.members.length} of ${attempted} draft${attempted === 1 ? "" : "s"} agree${g.members.length === 1 ? "s" : ""}` : `0 of ${attempted} drafts passed`);
  stats();
  if (verdict.kind === "none") {
    emit({ t: "consensus.formed", clusters: [], agreement: label(), total: attempted });
    const closest = [...candidates].sort((a, b) => rank(b) - rank(a))[0];
    const why = closest?.diagnostics?.[0];
    emit({
      t: "build.failed",
      stage: "test",
      reason: why ? `No draft passed every check. The closest one failed because ${formatDiagnostic(why)}.` : "No draft passed every check.",
      closest: closest?.id,
      suggestions: ["Retry with more drafts", "Simplify the request into one result", "Give an example of the result you expect"],
    });
    emit({ t: "build.ended", outcome: "failed", ms: Math.round(clock() - started) });
    return { outcome: "failed", route: decision.route, candidates, clusters: groups, modelCalls, examples, ms: clock() - started, tables, files, intent, reason: why ? formatDiagnostic(why) : "no candidate passed" };
  }
  let winnerGroup: Group = verdict.kind === "winner" ? verdict.group : verdict.groups[0];
  let ambiguity: CrucibleResult["ambiguity"];
  if (verdict.kind === "split") {
    const [a, b] = verdict.groups;
    const ca = candidates.find((c) => c.id === a.members[0])!;
    const cb = candidates.find((c) => c.id === b.members[0])!;
    const diff = distinguishing(ca.plan!, cb.plan!, [{ id: "real", label: "your data", inputs: realInputs }, ...variants], now);
    if (diff) {
      const options2: AmbiguityOption[] = [a, b].map((g) => {
        const c = candidates.find((x) => x.id === g.members[0])!;
        const r = runPlan(c.plan!, diff.variant.inputs, { now: diff.variant.now ?? now });
        const f = r.outputs.find((o) => o.kind === "file") as Extract<(typeof r.outputs)[number], { kind: "file" }> | undefined;
        return { cluster: g.id, candidate: c.id, english: englishRecipe(c.recipe!).map((l) => l.text), output: f ? previewTable(f.table) : { columns: [], rows: [], total: 0 } };
      });
      emit({ t: "consensus.formed", clusters: groups.map((g) => ({ id: g.id, members: g.members, fingerprint: g.fingerprint, size: g.members.length })), agreement: `${a.members.length} and ${b.members.length} of ${attempted} drafts read it differently`, total: attempted });
      emit({
        t: "ambiguity.found",
        question: "Two readings of your request give different results here. Which did you mean?",
        input: Object.fromEntries(Object.entries(diff.variant.inputs).map(([k, t]) => [k, previewTable(t)])),
        options: options2,
      });
      const answer = options.ask ? await options.ask({ options: options2 }) : undefined;
      const pick = answer ? groups.find((g) => g.id === answer.cluster) : undefined;
      winnerGroup = pick ?? a;
      ambiguity = { asked: !!options.ask, chosen: winnerGroup.id };
      emit({ t: "ambiguity.resolved", cluster: winnerGroup.id, candidate: winnerGroup.members[0] });
      if (pick) {
        const chosenCandidate = candidates.find((x) => x.id === pick.members[0])!;
        const r = runPlan(chosenCandidate.plan!, diff.variant.inputs, { now: diff.variant.now ?? now });
        const f = r.outputs.find((o) => o.kind === "file") as Extract<(typeof r.outputs)[number], { kind: "file" }> | undefined;
        if (f) {
          const example: Example = {
            id: `ex${examples.length + 1}`,
            kind: "choice",
            input: Object.fromEntries(Object.entries(diff.variant.inputs).map(([k, t]) => [k, previewTable(t)])),
            output: f.name,
            expected: f.value !== undefined ? f.value : f.table.rows.map((row) => Object.fromEntries(f.table.columns.map((c) => [c, row[c] ?? null]))),
            note: "chosen when two readings disagreed",
          };
          examples.push(example);
          emit({ t: "example.added", example });
        }
      }
    } else winnerGroup = a;
  }
  if (!ambiguity)
    emit({
      t: "consensus.formed",
      clusters: groups.map((g) => ({ id: g.id, members: g.members, fingerprint: g.fingerprint, size: g.members.length })),
      winner: winnerGroup.members[0],
      agreement: label(winnerGroup),
      total: attempted,
    });
  else
    emit({
      t: "consensus.formed",
      clusters: groups.map((g) => ({ id: g.id, members: g.members, fingerprint: g.fingerprint, size: g.members.length })),
      winner: winnerGroup.members[0],
      agreement: `you chose: ${winnerGroup.members.length} of ${attempted} drafts`,
      total: attempted,
    });

  // ---- preview, verification, review ------------------------------------------
  // The representative is the lowest-temperature member: the most conservative draft.
  const winner = winnerGroup.members.map((id) => candidates.find((c) => c.id === id)!).sort((x, y) => x.temperature - y.temperature)[0];
  // Bind connector-sourced slots to their operation, so approval covers which service is read.
  for (const input of winner.recipe!.inputs) {
    const src = files.find((f) => f.slot === input.slot)?.source;
    if (src) input.source = src;
  }
  preview(winner, false);
  const lowered = options.lower?.(winner.recipe!, winner.plan!);
  const checkInputs = [loadInputs(winner.recipe, files), ...variants.map((v) => v.inputs)];
  const extra = options.verify ? await options.verify(winner.recipe!, winner.plan!, checkInputs) : [];
  for (const x of extra) emit({ t: "check.result", id: winner.id, kind: x.kind, name: x.name, passed: x.passed, detail: x.detail });
  const hash = recipeHash(winner.recipe!, lowered?.irHash);
  const grants = defaultGrants(winner.recipe!, Object.fromEntries(files.map((f) => [f.slot, f.name])), operations);
  const previous = base ? defaultGrants(base.recipe, {}, operations) : undefined;
  const failedChecks = extra.filter((x) => !x.passed).length;
  emit({
    t: "review.ready",
    candidate: winner.id,
    hash,
    irHash: lowered?.irHash,
    passport: passportFor(grants, previous),
    typescript: lowered?.typescript,
    ir: lowered?.ir as never,
    checks: { passed: extra.length - failedChecks, failed: failedChecks },
  });
  const english = englishRecipe(winner.recipe!, (s) => tables[s]?.columns ?? []).map((l) => l.text);
  const result: CrucibleResult = {
    outcome: "review",
    route: decision.route,
    winner: { recipe: winner.recipe!, plan: winner.plan!, hash, title: intent.title, description: intent.restatement, english, agreement: label(winnerGroup) },
    candidates,
    clusters: groups,
    modelCalls,
    examples,
    timeToPreviewMs: firstPreviewAt,
    ms: clock() - started,
    tables,
    files,
    intent,
    ambiguity,
    schedule: parseSchedule(request),
  };
  stats();
  emit({ t: "build.ended", outcome: "review", ms: Math.round(clock() - started) });
  return result;
}

function rank(c: Candidate): number {
  const order = ["stopped", "schema", "parse", "type", "budget", "runtime", "example", "property"];
  return c.executed ? 99 : order.indexOf(c.stage ?? "schema");
}
