/**
 * A JSON source the person adds by URL (a status page, a public dataset, an
 * internal API). Read-only: one GET, rows taken from the first array of
 * objects in the reply. Only the URL's own host is reachable.
 */
import type { ConnectorInfo } from "../../core/contracts/connector";
import type { Json } from "../../core/table";
import { connectorFetch, isLoopbackUrl } from "../egress";
import { ConnectorError, rowsFrom, type Connector } from "./types";

export type HttpSourceConfig = { id: string; name: string; url: string; headers?: Record<string, string> };

const MAX_BYTES = 5 * 1024 * 1024;

export class HttpApiConnector implements Connector {
  readonly id: string;
  constructor(private readonly cfg: HttpSourceConfig) {
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(cfg.id)) throw new ConnectorError("A source id is lowercase letters, digits and dashes.", "INVALID");
    this.id = cfg.id;
  }

  info(): ConnectorInfo {
    const u = new URL(this.cfg.url);
    const ok = u.protocol === "https:" || isLoopbackUrl(u);
    return {
      id: this.id,
      name: this.cfg.name,
      description: `Rows from ${u.host}${u.pathname}`,
      kind: "http",
      status: ok ? "connected" : "error",
      mode: "live",
      egress: ok && !isLoopbackUrl(u) ? [u.hostname] : [],
      setup: ok ? undefined : "Use an https:// address.",
      operations: [{ id: `${this.id}.rows`, kind: "read", permission: `${this.id}.read`, description: `Rows from ${this.cfg.name}`, inputSchema: { type: "object", properties: {} }, sideEffect: "none", provides: [`${this.id}.read`] }],
    };
  }

  async read(opId: string): Promise<Record<string, Json>[]> {
    if (opId !== `${this.id}.rows`) throw new ConnectorError(`${this.id} has no read ${opId}`, "UNKNOWN_OPERATION");
    const res = await connectorFetch(this.id, this.cfg.url, { headers: { accept: "application/json", ...(this.cfg.headers ?? {}) }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new ConnectorError(`${this.cfg.name} answered ${res.status}.`);
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new ConnectorError(`${this.cfg.name} sent more than 5 MB.`);
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new ConnectorError(`${this.cfg.name} did not send JSON.`);
    }
    return rowsFrom(value).slice(0, 100_000);
  }

  async write(): Promise<never> {
    throw new ConnectorError("HTTP sources are read-only.", "UNKNOWN_OPERATION");
  }
}
