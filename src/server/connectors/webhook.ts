/** Posts to a Slack or Discord channel through an incoming webhook the person created. */
import type { ConnectorInfo } from "../../core/contracts/connector";
import type { Json } from "../../core/table";
import { connectorFetch } from "../egress";
import { ConnectorError, type Connector, type WriteResult } from "./types";

export type WebhookConfig = { url: string; kind?: "slack" | "discord"; channel?: string };

export class WebhookConnector implements Connector {
  readonly id = "chat";
  private readonly host: string;
  private readonly kind: "slack" | "discord";
  constructor(private readonly cfg: WebhookConfig) {
    const u = new URL(cfg.url);
    this.host = u.hostname;
    this.kind = cfg.kind ?? (/discord/.test(u.hostname) ? "discord" : "slack");
  }

  info(): ConnectorInfo {
    const known = /^(hooks\.slack\.com|discord\.com|discordapp\.com)$/.test(this.host);
    return {
      id: "chat",
      name: this.kind === "slack" ? "Slack" : "Discord",
      description: `Posts to ${this.cfg.channel ?? "one channel"} through its webhook.`,
      kind: "builtin",
      status: known ? "connected" : "error",
      mode: "live",
      egress: known ? [this.host] : [],
      setup: known ? undefined : "The webhook must be a hooks.slack.com or discord.com address.",
      operations: [
        { id: "chat.post", kind: "write", permission: "chat.post", description: `Post a message to the ${this.kind === "slack" ? "Slack" : "Discord"} channel`, inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false }, sideEffect: "irreversible", provides: ["chat.post"] },
      ],
    };
  }

  async read(): Promise<Record<string, Json>[]> {
    throw new ConnectorError("A chat webhook can only post.", "UNKNOWN_OPERATION");
  }

  async write(opId: string, args: Record<string, Json>): Promise<WriteResult> {
    if (opId !== "chat.post") throw new ConnectorError(`chat has no operation ${opId}`, "UNKNOWN_OPERATION");
    const text = String(args.text ?? "").slice(0, 3500);
    const res = await connectorFetch(this.id, this.cfg.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(this.kind === "slack" ? { text } : { content: text.slice(0, 2000) }) });
    if (!res.ok) throw new ConnectorError(`The channel refused the message (${res.status}).`);
    return { detail: `posted: ${text.slice(0, 80)}` };
  }
}
