/**
 * Any MCP server as a connector: its tools become operations. Tools marked
 * readOnlyHint with no required arguments are reads; every other tool is a
 * write, which needs its own grant and approval like any effect. HTTP servers
 * are reached only through connectorFetch (loopback, or the one host the
 * person entered).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ConnectorInfo, ConnectorOperation } from "../../core/contracts/connector";
import type { Json } from "../../core/table";
import { connectorFetch, isLoopbackUrl } from "../egress";
import { ConnectorError, rowsFrom, type Connector, type WriteResult } from "./types";

export type McpServerConfig = { id: string; name: string; url: string };

type ToolInfo = { name: string; description?: string; inputSchema: Record<string, unknown>; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } };

export class McpClientConnector implements Connector {
  readonly id: string;
  private tools: ToolInfo[] = [];
  private error?: string;
  private client?: Client;

  constructor(private readonly cfg: McpServerConfig) {
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(cfg.id)) throw new ConnectorError("A server id is lowercase letters, digits and dashes.", "INVALID");
    this.id = cfg.id;
  }

  private host(): string | undefined {
    const u = new URL(this.cfg.url);
    return isLoopbackUrl(u) ? undefined : u.hostname;
  }

  private async connect(): Promise<Client> {
    if (this.client) return this.client;
    const client = new Client({ name: "forge", version: "2.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(this.cfg.url), { fetch: (url, init) => connectorFetch(this.id, url, init) });
    await client.connect(transport);
    this.client = client;
    return client;
  }

  /** Lists the server's tools; call after registering (egress is open by then). */
  async refresh(): Promise<void> {
    try {
      const client = await this.connect();
      const { tools } = await client.listTools();
      this.tools = tools as ToolInfo[];
      this.error = undefined;
    } catch (e) {
      this.error = (e as Error).message.slice(0, 200);
      this.client = undefined;
    }
  }

  private ops(): ConnectorOperation[] {
    return this.tools.map((t) => {
      const required = (t.inputSchema.required as string[] | undefined) ?? [];
      const read = t.annotations?.readOnlyHint === true && required.length === 0;
      return {
        id: `${this.id}.${t.name.replace(/[^\w-]/g, "_")}`,
        kind: read ? "read" : "write",
        permission: `${this.id}.${t.name}`,
        description: (t.description ?? t.name).slice(0, 200),
        inputSchema: read ? { type: "object", properties: {} } : t.inputSchema,
        sideEffect: read ? "none" : t.annotations?.destructiveHint === false ? "reversible" : "irreversible",
        provides: [`${this.id}.${read ? "read" : "act"}`],
      };
    });
  }

  info(): ConnectorInfo {
    const host = this.host();
    return {
      id: this.id,
      name: this.cfg.name,
      description: `Tools from the MCP server at ${new URL(this.cfg.url).host}`,
      kind: "mcp",
      status: this.error ? "error" : "connected",
      mode: "live",
      egress: host ? [host] : [],
      setup: this.error,
      operations: this.ops(),
    };
  }

  private tool(opId: string): ToolInfo {
    const t = this.tools.find((x) => `${this.id}.${x.name.replace(/[^\w-]/g, "_")}` === opId);
    if (!t) throw new ConnectorError(`${this.cfg.name} has no tool for ${opId}`, "UNKNOWN_OPERATION");
    return t;
  }

  private async call(opId: string, args: Record<string, Json>): Promise<{ structured?: unknown; text: string; isError: boolean }> {
    const client = await this.connect();
    const r = (await client.callTool({ name: this.tool(opId).name, arguments: args })) as { structuredContent?: unknown; content?: { type: string; text?: string }[]; isError?: boolean };
    const text = (r.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
    return { structured: r.structuredContent, text, isError: r.isError === true };
  }

  async read(opId: string): Promise<Record<string, Json>[]> {
    const r = await this.call(opId, {});
    if (r.isError) throw new ConnectorError(`${this.cfg.name}: ${r.text.slice(0, 200)}`);
    if (r.structured) return rowsFrom(r.structured);
    try {
      const rows = rowsFrom(JSON.parse(r.text));
      if (rows.length) return rows;
    } catch {
      /* plain text */
    }
    return r.text.split("\n").filter(Boolean).map((line) => ({ line }));
  }

  async write(opId: string, args: Record<string, Json>): Promise<WriteResult> {
    const r = await this.call(opId, args);
    if (r.isError) throw new ConnectorError(`${this.cfg.name} refused: ${r.text.slice(0, 200)}`);
    return { detail: r.text.slice(0, 120) || "done" };
  }
}
