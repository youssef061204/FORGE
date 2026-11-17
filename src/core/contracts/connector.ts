/**
 * The connector contract. A connector is a set of typed operations that read
 * rows or propose effects. Generated recipes never call a connector: the
 * broker does, after checking each call against a grant bound to the exact
 * approved program. Descriptors are data, so the same contract covers built-in
 * connectors, MCP servers, HTTP APIs and evaluation fixtures.
 */
import type { JsonSchema } from "./json-schema";

export type ConnectorStatus = "connected" | "needs_consent" | "not_configured" | "error";

export type ConnectorOperation = {
  /** Globally unique, `<connector>.<name>`, e.g. mail.messages or notify.send */
  id: string;
  kind: "read" | "write";
  /** The permission a grant names, e.g. mail.read */
  permission: string;
  description: string;
  inputSchema: JsonSchema;
  /** For writes: how far the effect reaches. */
  sideEffect: "none" | "reversible" | "irreversible";
  /** Capability ids this operation provides (routing). */
  provides?: string[];
};

export type ConnectorInfo = {
  id: string;
  name: string;
  description: string;
  kind: "builtin" | "mcp" | "http" | "fixture";
  status: ConnectorStatus;
  /** "test" for fixtures and samples: never presented as a real account. */
  mode: "live" | "test";
  operations: ConnectorOperation[];
  /** Hosts the broker may contact for this connector (never the recipe). */
  egress?: string[];
  setup?: string;
};

/** Required and allowed argument names, for the compiler and the model prompt. */
export function actionSpec(op: ConnectorOperation): { op: string; required: string[]; properties: string[]; description: string } {
  const props = (op.inputSchema.properties ?? {}) as Record<string, unknown>;
  return { op: op.id, required: ((op.inputSchema.required ?? []) as string[]).slice(), properties: Object.keys(props), description: op.description };
}

/** A connector read becomes an input file with this name, so drafts see its rows like any file. */
export function readFileName(op: ConnectorOperation): string {
  return `${op.id.replace(/\./g, "-")}.json`;
}

/** The file text a connector read becomes, at build time and at run time alike. */
export function readFileText(rows: unknown[]): string {
  return JSON.stringify(rows);
}

export function capabilitiesOf(connectors: ConnectorInfo[]): Set<string> {
  const out = new Set<string>();
  for (const c of connectors) if (c.status === "connected") for (const op of c.operations) for (const p of op.provides ?? []) out.add(p);
  return out;
}
