/**
 * The connector registry. Built-in connectors come from the person's
 * settings; evaluation and samples register fixtures. Egress for a connector
 * opens only while it is registered and connected, and only to the hosts it
 * declares.
 */
import type { ConnectorInfo, ConnectorOperation } from "../../core/contracts/connector";
import type { CapabilityId } from "../../core/contracts/capabilities";
import { allowConnectorHosts, revokeConnectorHosts } from "../egress";
import type { Bus } from "../bus";
import type { Repo } from "../store/repo";
import { NotifyConnector } from "./notify";
import { LocalMailConnector } from "./local-mail";
import { LocalCalendarConnector } from "./local-calendar";
import { WebhookConnector, type WebhookConfig } from "./webhook";
import { HttpApiConnector, type HttpSourceConfig } from "./http-api";
import { GmailConnector, GoogleCalendarConnector, type GoogleConfig } from "./google";
import { McpClientConnector, type McpServerConfig } from "./mcp-client";
import { ConnectorError, type Connector } from "./types";

export type ConnectorSettings = {
  mail?: { folder: string };
  calendar?: { file: string };
  webhook?: WebhookConfig;
  google?: GoogleConfig;
  http?: HttpSourceConfig[];
  mcp?: McpServerConfig[];
};

export class ConnectorHub {
  private readonly connectors = new Map<string, Connector>();

  constructor(
    private readonly repo?: Repo,
    private readonly bus?: Bus,
  ) {
    if (repo) this.register(new NotifyConnector(repo, bus));
  }

  register(c: Connector) {
    this.connectors.set(c.id, c);
    const info = c.info();
    if (info.status === "connected" && info.egress?.length) allowConnectorHosts(c.id, info.egress);
    else revokeConnectorHosts(c.id);
    this.bus?.publish({ t: "connectors.changed", connectorId: c.id });
  }

  unregister(id: string) {
    this.connectors.delete(id);
    revokeConnectorHosts(id);
    this.bus?.publish({ t: "connectors.changed", connectorId: id });
  }

  get(id: string): Connector | undefined {
    return this.connectors.get(id);
  }

  list(): ConnectorInfo[] {
    return [...this.connectors.values()].map((c) => c.info());
  }

  /** Operations of connected connectors, which builds may offer to drafts. */
  connectedOperations(): ConnectorOperation[] {
    return this.list()
      .filter((c) => c.status === "connected")
      .flatMap((c) => c.operations);
  }

  /** Capabilities connected connectors provide, for routing. */
  enabled(): Partial<Record<CapabilityId, boolean>> {
    const out: Record<string, boolean> = {};
    for (const op of this.connectedOperations()) for (const p of op.provides ?? []) out[p] = true;
    return out as Partial<Record<CapabilityId, boolean>>;
  }

  resolve(opId: string): { connector: Connector; op: ConnectorOperation } {
    for (const c of this.connectors.values()) {
      const op = c.info().operations.find((o) => o.id === opId);
      if (op) return { connector: c, op };
    }
    throw new ConnectorError(`No connected service offers ${opId}.`, "UNKNOWN_OPERATION");
  }

  /** Rebuilds the built-in connectors from saved settings. */
  configure(settings: ConnectorSettings) {
    for (const id of [...this.connectors.keys()]) if (id !== "notify" && !this.connectors.get(id)!.info().kind.startsWith("fixture")) this.unregister(id);
    if (settings.mail?.folder) this.register(new LocalMailConnector(settings.mail.folder));
    if (settings.calendar?.file) this.register(new LocalCalendarConnector(settings.calendar.file));
    if (settings.webhook?.url) this.register(new WebhookConnector(settings.webhook));
    if (settings.google?.refreshToken) {
      if (settings.google.gmail !== false) this.register(new GmailConnector(settings.google));
      if (settings.google.calendar !== false) this.register(new GoogleCalendarConnector(settings.google));
    }
    for (const h of settings.http ?? []) this.register(new HttpApiConnector(h));
    for (const m of settings.mcp ?? []) {
      const c = new McpClientConnector(m);
      this.register(c);
      void c.refresh().then(() => this.register(c));
    }
  }
}
