/**
 * The permission passport: exactly what an approved tool may do, what it
 * cannot do, and what changed since the previous version. Derived from the
 * recipe, never written by a model.
 */
import type { Recipe } from "../recipe/schema";
import type { ConnectorOperation } from "./connector";

export type SlotScope = "exact-file" | "any-file" | "watched-folder" | "connector";
export type Grant =
  | { kind: "read"; slot: string; scope: SlotScope; file?: string; folder?: string; op?: string; permission?: string; label?: string }
  | { kind: "call"; op: string; permission: string; maxCalls: number; sideEffect: ConnectorOperation["sideEffect"]; label?: string }
  | { kind: "memory"; what: string }
  | { kind: "write"; output: string; maxBytes: number }
  | { kind: "view"; name: string };

export type Passport = {
  can: { grant: Grant; text: string }[];
  cannot: string[];
  limits: { maxInputBytes: number; maxRows: number; maxMs: number };
  executes: "recipe" | "custom-code";
  delta?: { added: string[]; removed: string[] };
};

export const DEFAULT_LIMITS = { maxInputBytes: 10 * 1024 * 1024, maxRows: 100_000, maxMs: 5_000 };
export const DEFAULT_OUTPUT_BYTES = 10 * 1024 * 1024;

function grantText(g: Grant): string {
  if (g.kind === "read") {
    if (g.scope === "connector") return `Read ${(g.label ?? g.op ?? "").replace(/^(?:List|Read|Get) /, "")} (${g.permission}), and nothing else from that service`;
    if (g.scope === "exact-file") return `Read ${g.file ?? g.slot}, and only that file`;
    if (g.scope === "watched-folder") return `Read new files that appear in ${g.folder ?? "the watched folder"}`;
    return `Read the ${g.slot} file you hand it each time it runs`;
  }
  if (g.kind === "write") return `Save ${g.output} (up to ${formatBytes(g.maxBytes)})`;
  if (g.kind === "call") return `${g.label ?? g.op} (${g.permission}), at most ${g.maxCalls} times per run${g.sideEffect === "irreversible" ? "; this can't be undone" : ""}`;
  if (g.kind === "memory") return `Remember ${g.what}, so it acts on each item once`;
  return `Show “${g.name}” on its dashboard`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${Math.round((n / 1024 / 1024) * 10) / 10} MB`;
}

export const DEFAULT_MAX_CALLS = 50;

export function defaultGrants(recipe: Recipe, files: Record<string, string | undefined> = {}, ops: ConnectorOperation[] = []): Grant[] {
  const grants: Grant[] = recipe.inputs.map((i): Grant => {
    const op = i.source ? ops.find((o) => o.id === i.source) : undefined;
    if (i.source) return { kind: "read", slot: i.slot, scope: "connector", op: i.source, permission: op?.permission ?? i.source, label: op?.description };
    return { kind: "read", slot: i.slot, scope: "any-file", ...(files[i.slot] ? { file: files[i.slot] } : {}) };
  });
  const called = new Set<string>();
  for (const o of recipe.outputs) {
    if (o.kind === "file") grants.push({ kind: "write", output: o.name, maxBytes: DEFAULT_OUTPUT_BYTES });
    else if (o.kind === "action") {
      if (called.has(o.op)) continue;
      called.add(o.op);
      const op = ops.find((x) => x.id === o.op);
      grants.push({ kind: "call", op: o.op, permission: op?.permission ?? o.op, maxCalls: DEFAULT_MAX_CALLS, sideEffect: op?.sideEffect ?? "irreversible", label: op?.description });
    } else grants.push({ kind: "view", name: o.title ?? `${o.type} chart` });
  }
  if (recipe.steps.some((s) => s.op === "unseen")) grants.push({ kind: "memory", what: "which items it has already handled" });
  return grants;
}

/** Permission strings a tool holds, for display and evaluation. */
export function permissionsOf(grants: Grant[]): string[] {
  const out = new Set<string>();
  for (const g of grants) {
    if (g.kind === "read") out.add(g.scope === "connector" ? g.permission! : `read:${g.file ?? g.slot}`);
    else if (g.kind === "write") out.add("write:outputs");
    else if (g.kind === "call") out.add(g.permission);
  }
  return [...out].sort();
}

export function grantKey(g: Grant): string {
  if (g.kind === "read") return `read:${g.slot}:${g.scope}${g.file ? ":" + g.file : ""}${g.folder ? ":" + g.folder : ""}${g.op ? ":" + g.op : ""}`;
  if (g.kind === "write") return `write:${g.output}:${g.maxBytes}`;
  if (g.kind === "call") return `call:${g.op}:${g.permission}:${g.maxCalls}`;
  if (g.kind === "memory") return `memory:${g.what}`;
  return `view:${g.name}`;
}

export function passportFor(grants: Grant[], previous?: Grant[], executes: Passport["executes"] = "recipe"): Passport {
  const services = grants.some((g) => g.kind === "call" || (g.kind === "read" && g.scope === "connector"));
  const cannot = [
    services ? "Reach any service or operation not listed above" : "Use the network",
    "Read any file you didn't hand it",
    "Change or delete your files",
    executes === "recipe" ? "Run code written by a model" : "Run outside its locked sandbox",
    "Keep running forever",
  ];
  const passport: Passport = {
    can: grants.map((grant) => ({ grant, text: grantText(grant) })),
    cannot,
    limits: { ...DEFAULT_LIMITS },
    executes,
  };
  if (previous) {
    const before = new Set(previous.map(grantKey));
    const after = new Set(grants.map(grantKey));
    passport.delta = {
      added: grants.filter((g) => !before.has(grantKey(g))).map(grantText),
      removed: previous.filter((g) => !after.has(grantKey(g))).map(grantText),
    };
  }
  return passport;
}
