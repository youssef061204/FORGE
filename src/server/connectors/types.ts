/**
 * Server-side connector interface. Only the broker calls write(); recipes
 * never see a connector, only the rows a read returned and the calls they
 * proposed.
 */
import type { ConnectorInfo } from "../../core/contracts/connector";
import type { Json } from "../../core/table";

export type WriteResult = { ref?: string; detail: string };

export interface Connector {
  readonly id: string;
  info(): ConnectorInfo;
  /** Rows for a read operation. Reads are safe to repeat. */
  read(opId: string, args?: Record<string, Json>): Promise<Record<string, Json>[]>;
  /** Carry out one call. effectKey is unique per (tool, program, event, call); connectors that can, pass it on for idempotency. */
  write(opId: string, args: Record<string, Json>, effectKey: string): Promise<WriteResult>;
}

export class ConnectorError extends Error {
  constructor(
    message: string,
    readonly code: "NOT_CONFIGURED" | "UNKNOWN_OPERATION" | "REMOTE" | "INVALID" = "REMOTE",
  ) {
    super(message);
    this.name = "ConnectorError";
  }
}

/** Rows from an arbitrary JSON payload: the first array of objects found. */
export function rowsFrom(value: unknown, depth = 0): Record<string, Json>[] {
  if (Array.isArray(value)) return value.filter((x) => x && typeof x === "object" && !Array.isArray(x)) as Record<string, Json>[];
  if (depth > 4 || !value || typeof value !== "object") return [];
  for (const v of Object.values(value)) {
    const rows = rowsFrom(v, depth + 1);
    if (rows.length) return rows;
  }
  return [];
}
