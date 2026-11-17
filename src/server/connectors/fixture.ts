/**
 * A generic in-memory connector driven entirely by a descriptor: reads list a
 * collection, writes append a row or update one row selected by a key. Used by
 * evaluation fixtures and samples; it never claims to be a real account
 * (mode "test"). Nothing here branches on an operation's name.
 */
import type { ConnectorInfo, ConnectorOperation } from "../../core/contracts/connector";
import type { Json } from "../../core/table";
import { ConnectorError, type Connector, type WriteResult } from "./types";

export type FixtureOperation = ConnectorOperation & { result?: { collection: string }; effect?: { kind: "append" | "update"; collection: string; key?: string } };
export type FixtureSpec = {
  id: string;
  name: string;
  description: string;
  status: ConnectorInfo["status"];
  capabilities?: string[];
  operations: (Omit<FixtureOperation, "sideEffect"> & { sideEffect?: ConnectorOperation["sideEffect"] })[];
  collections: Record<string, Record<string, Json>[]>;
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export class FixtureConnector implements Connector {
  readonly id: string;
  readonly collections: Record<string, Record<string, Json>[]>;
  /** Every committed call, in order: evaluation evidence. */
  readonly log: { op: string; args: Record<string, Json>; effectKey: string }[] = [];
  private seq = 0;

  constructor(private readonly spec: FixtureSpec) {
    this.id = spec.id;
    this.collections = clone(spec.collections);
  }

  info(): ConnectorInfo {
    const caps = this.spec.capabilities ?? [];
    return {
      id: this.spec.id,
      name: this.spec.name,
      description: this.spec.description,
      kind: "fixture",
      status: this.spec.status,
      mode: "test",
      operations: this.spec.operations.map((o) => ({
        id: o.id,
        kind: o.kind,
        permission: o.permission,
        description: o.description,
        inputSchema: o.inputSchema,
        sideEffect: o.sideEffect ?? (o.kind === "read" ? "none" : o.effect?.kind === "update" ? "reversible" : "irreversible"),
        // Reads provide the connector's read capabilities; writes its others.
        provides: caps.filter((c) => (o.kind === "read" ? /\.read$/.test(c) : !/\.read$/.test(c))),
      })),
    };
  }

  replace(collection: string, rows: Record<string, Json>[]) {
    this.collections[collection] = clone(rows);
  }

  private op(opId: string): FixtureOperation {
    const op = this.spec.operations.find((o) => o.id === opId) as FixtureOperation | undefined;
    if (!op) throw new ConnectorError(`${this.id} has no operation ${opId}`, "UNKNOWN_OPERATION");
    if (this.spec.status !== "connected") throw new ConnectorError(`${this.spec.name} is not connected`, "NOT_CONFIGURED");
    return op;
  }

  async read(opId: string): Promise<Record<string, Json>[]> {
    const op = this.op(opId);
    if (op.kind !== "read" || !op.result) throw new ConnectorError(`${opId} is not a read`, "INVALID");
    return clone(this.collections[op.result.collection] ?? []);
  }

  async write(opId: string, args: Record<string, Json>, effectKey: string): Promise<WriteResult> {
    const op = this.op(opId);
    if (op.kind !== "write" || !op.effect) throw new ConnectorError(`${opId} is not a write`, "INVALID");
    const rows = (this.collections[op.effect.collection] ??= []);
    if (op.effect.kind === "append") {
      const id = `${this.id}-${++this.seq}`;
      rows.push({ id, ...clone(args) });
      this.log.push({ op: opId, args: clone(args), effectKey });
      return { ref: id, detail: `added to ${op.effect.collection}` };
    }
    const key = op.effect.key ?? "id";
    const matches = rows.filter((r) => r[key] === args[key]);
    if (matches.length !== 1) throw new ConnectorError(`${opId} needs exactly one ${op.effect.collection} row with ${key} ${JSON.stringify(args[key])}; found ${matches.length}`, "INVALID");
    for (const [k, v] of Object.entries(args)) if (k !== key && v !== null) matches[0][k] = clone(v);
    this.log.push({ op: opId, args: clone(args), effectKey });
    return { ref: String(args[key]), detail: `updated ${op.effect.collection} ${String(args[key])}` };
  }
}
