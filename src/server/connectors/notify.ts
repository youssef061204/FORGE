/**
 * Notifications on this computer: stored locally, pushed to open FORGE pages
 * (which may raise a system notification if the person allowed it). No
 * network. Always available.
 */
import type { ConnectorInfo } from "../../core/contracts/connector";
import type { Json } from "../../core/table";
import type { Bus } from "../bus";
import type { Repo } from "../store/repo";
import { ConnectorError, type Connector, type WriteResult } from "./types";

export class NotifyConnector implements Connector {
  readonly id = "notify";
  constructor(
    private readonly repo: Repo,
    private readonly bus?: Bus,
  ) {}

  info(): ConnectorInfo {
    return {
      id: "notify",
      name: "Notifications",
      description: "Shows a notification on this computer.",
      kind: "builtin",
      status: "connected",
      mode: "live",
      operations: [
        {
          id: "notify.send",
          kind: "write",
          permission: "notify.send",
          description: "Show a notification with a title and text",
          inputSchema: { type: "object", properties: { title: { type: "string" }, text: { type: "string" } }, required: ["text"], additionalProperties: false },
          sideEffect: "reversible",
          provides: ["notify.local"],
        },
        {
          id: "notify.history",
          kind: "read",
          permission: "notify.read",
          description: "Notifications FORGE has shown (title, text, at)",
          inputSchema: { type: "object", properties: {} },
          sideEffect: "none",
        },
      ],
    };
  }

  async read(opId: string): Promise<Record<string, Json>[]> {
    if (opId !== "notify.history") throw new ConnectorError(`notify has no read ${opId}`, "UNKNOWN_OPERATION");
    return this.repo.notifications(200).map((n) => ({ title: n.title, text: n.text, at: n.at }));
  }

  async write(opId: string, args: Record<string, Json>, effectKey: string): Promise<WriteResult> {
    if (opId !== "notify.send") throw new ConnectorError(`notify has no operation ${opId}`, "UNKNOWN_OPERATION");
    const text = String(args.text ?? "").slice(0, 1000);
    const title = String(args.title ?? "FORGE").slice(0, 120);
    const row = this.repo.addNotification({ title, text, effectKey });
    this.bus?.publish({ t: "notification", id: row.id, title, text });
    return { ref: row.id, detail: `notified: ${text.slice(0, 80)}` };
  }
}
