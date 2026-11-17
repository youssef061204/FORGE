/**
 * Gmail and Google Calendar through the person's own OAuth client (Google
 * Cloud "Desktop app" credentials and a refresh token; see docs/CONNECTORS.md).
 * FORGE never ships credentials. Requests go only to Google's API hosts.
 */
import type { ConnectorInfo } from "../../core/contracts/connector";
import { sha256Hex } from "../../core/hash";
import type { Json } from "../../core/table";
import { connectorFetch } from "../egress";
import { ConnectorError, type Connector, type WriteResult } from "./types";

export type GoogleConfig = { clientId: string; clientSecret: string; refreshToken: string; gmail?: boolean; calendar?: boolean; send?: boolean };

class GoogleAuth {
  private token?: { value: string; until: number };
  constructor(
    private readonly cfg: GoogleConfig,
    private readonly connectorId: string,
  ) {}
  async header(): Promise<Record<string, string>> {
    if (!this.token || Date.now() > this.token.until) {
      const res = await connectorFetch(this.connectorId, "https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, refresh_token: this.cfg.refreshToken, grant_type: "refresh_token" }),
      });
      if (!res.ok) throw new ConnectorError(`Google refused the saved sign-in (${res.status}). Sign in again in Settings.`, "NOT_CONFIGURED");
      const j = (await res.json()) as { access_token: string; expires_in: number };
      this.token = { value: j.access_token, until: Date.now() + (j.expires_in - 60) * 1000 };
    }
    return { authorization: `Bearer ${this.token.value}` };
  }
}

async function getJson(connectorId: string, auth: GoogleAuth, url: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const res = await connectorFetch(connectorId, url, { ...init, headers: { ...(await auth.header()), "content-type": "application/json", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new ConnectorError(`Google answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as Record<string, unknown>;
}

const header = (headers: { name: string; value: string }[] | undefined, name: string) => headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "";

export class GmailConnector implements Connector {
  readonly id = "gmail";
  private readonly auth: GoogleAuth;
  constructor(private readonly cfg: GoogleConfig) {
    this.auth = new GoogleAuth(cfg, this.id);
  }

  info(): ConnectorInfo {
    const ops: ConnectorInfo["operations"] = [
      { id: "gmail.messages", kind: "read", permission: "gmail.read", description: "Recent inbox messages (id, from, to, subject, date, unread, snippet)", inputSchema: { type: "object", properties: {} }, sideEffect: "none", provides: ["email.read"] },
      { id: "gmail.draft", kind: "write", permission: "gmail.draft", description: "Create a Gmail draft (to, subject, body); it is not sent", inputSchema: { type: "object", properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } }, required: ["to", "subject", "body"], additionalProperties: false }, sideEffect: "reversible", provides: ["email.draft"] },
    ];
    if (this.cfg.send) ops.push({ id: "gmail.send", kind: "write", permission: "gmail.send", description: "Send an email (to, subject, body)", inputSchema: { type: "object", properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } }, required: ["to", "subject", "body"], additionalProperties: false }, sideEffect: "irreversible", provides: ["email.send"] });
    return { id: this.id, name: "Gmail", description: "Your Gmail inbox, through your own Google sign-in.", kind: "builtin", status: "connected", mode: "live", egress: ["oauth2.googleapis.com", "gmail.googleapis.com"], operations: ops };
  }

  async read(opId: string): Promise<Record<string, Json>[]> {
    if (opId !== "gmail.messages") throw new ConnectorError(`gmail has no read ${opId}`, "UNKNOWN_OPERATION");
    const list = await getJson(this.id, this.auth, "https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=50&labelIds=INBOX");
    const rows: Record<string, Json>[] = [];
    for (const m of (list.messages as { id: string }[] | undefined) ?? []) {
      const msg = await getJson(this.id, this.auth, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`);
      const headers = (msg.payload as { headers?: { name: string; value: string }[] })?.headers;
      const from = header(headers, "from");
      rows.push({ id: m.id, from: (/<([^>]+)>/.exec(from)?.[1] ?? from).toLowerCase(), to: header(headers, "to"), subject: header(headers, "subject"), date: new Date(Number(msg.internalDate)).toISOString(), unread: ((msg.labelIds as string[]) ?? []).includes("UNREAD"), snippet: String(msg.snippet ?? "") });
    }
    return rows;
  }

  async write(opId: string, args: Record<string, Json>, effectKey: string): Promise<WriteResult> {
    const raw = Buffer.from([`To: ${String(args.to)}`, `Subject: =?utf-8?B?${Buffer.from(String(args.subject)).toString("base64")}?=`, `X-FORGE-Effect: ${sha256Hex(effectKey).slice(0, 24)}`, "Content-Type: text/plain; charset=utf-8", "", String(args.body)].join("\r\n")).toString("base64url");
    if (opId === "gmail.draft") {
      const d = await getJson(this.id, this.auth, "https://gmail.googleapis.com/gmail/v1/users/me/drafts", { method: "POST", body: JSON.stringify({ message: { raw } }) });
      return { ref: String(d.id), detail: `draft to ${String(args.to)}` };
    }
    if (opId === "gmail.send" && this.cfg.send) {
      const d = await getJson(this.id, this.auth, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", body: JSON.stringify({ raw }) });
      return { ref: String(d.id), detail: `sent to ${String(args.to)}` };
    }
    throw new ConnectorError(`gmail has no operation ${opId}`, "UNKNOWN_OPERATION");
  }
}

export class GoogleCalendarConnector implements Connector {
  readonly id = "gcal";
  private readonly auth: GoogleAuth;
  constructor(cfg: GoogleConfig) {
    this.auth = new GoogleAuth(cfg, this.id);
  }

  info(): ConnectorInfo {
    const args = { title: { type: "string" }, start: { type: "string" }, end: { type: "string" }, location: { type: "string" } };
    return {
      id: this.id,
      name: "Google Calendar",
      description: "Your primary Google calendar, through your own Google sign-in.",
      kind: "builtin",
      status: "connected",
      mode: "live",
      egress: ["oauth2.googleapis.com", "www.googleapis.com"],
      operations: [
        { id: "gcal.events", kind: "read", permission: "gcal.read", description: "Events from 7 days ago to 60 days ahead (id, title, start, end, location)", inputSchema: { type: "object", properties: {} }, sideEffect: "none", provides: ["calendar.read"] },
        { id: "gcal.create", kind: "write", permission: "gcal.create", description: "Create an event (title, start, end in ISO time, optional location)", inputSchema: { type: "object", properties: args, required: ["title", "start"], additionalProperties: false }, sideEffect: "reversible", provides: ["calendar.create"] },
        { id: "gcal.update", kind: "write", permission: "gcal.update", description: "Change an event's title, start, end or location, selected by id", inputSchema: { type: "object", properties: { id: { type: "string" }, ...args }, required: ["id"], additionalProperties: false }, sideEffect: "reversible", provides: ["calendar.create"] },
      ],
    };
  }

  async read(opId: string): Promise<Record<string, Json>[]> {
    if (opId !== "gcal.events") throw new ConnectorError(`gcal has no read ${opId}`, "UNKNOWN_OPERATION");
    const from = new Date(Date.now() - 7 * 86400_000).toISOString();
    const to = new Date(Date.now() + 60 * 86400_000).toISOString();
    const j = await getJson(this.id, this.auth, `https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=${encodeURIComponent(from)}&timeMax=${encodeURIComponent(to)}`);
    return ((j.items as Record<string, unknown>[]) ?? []).map((e) => {
      const s = e.start as { dateTime?: string; date?: string } | undefined;
      const en = e.end as { dateTime?: string; date?: string } | undefined;
      return { id: String(e.id), title: String(e.summary ?? ""), start: s?.dateTime ? new Date(s.dateTime).toISOString() : (s?.date ?? null), end: en?.dateTime ? new Date(en.dateTime).toISOString() : (en?.date ?? null), location: String(e.location ?? "") };
    });
  }

  async write(opId: string, args: Record<string, Json>, effectKey: string): Promise<WriteResult> {
    const body = (a: Record<string, Json>) => ({ ...(a.title != null ? { summary: String(a.title) } : {}), ...(a.location != null ? { location: String(a.location) } : {}), ...(a.start != null ? { start: { dateTime: String(a.start) } } : {}), ...(a.end != null ? { end: { dateTime: String(a.end) } } : a.start != null ? { end: { dateTime: String(a.start) } } : {}) });
    if (opId === "gcal.create") {
      // Google accepts a caller-chosen id, which makes a repeated event a no-op.
      const id = sha256Hex(effectKey).slice(0, 26).replace(/[^a-v0-9]/g, "a");
      const res = await connectorFetch(this.id, "https://www.googleapis.com/calendar/v3/calendars/primary/events", { method: "POST", headers: { ...(await this.auth.header()), "content-type": "application/json" }, body: JSON.stringify({ id, ...body(args) }) });
      if (res.status === 409) return { ref: id, detail: "already created" };
      if (!res.ok) throw new ConnectorError(`Google answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return { ref: id, detail: `created "${String(args.title)}"` };
    }
    if (opId === "gcal.update") {
      const { id, ...rest } = args;
      await getJson(this.id, this.auth, `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(String(id))}`, { method: "PATCH", body: JSON.stringify(body(rest)) });
      return { ref: String(id), detail: "updated" };
    }
    throw new ConnectorError(`gcal has no operation ${opId}`, "UNKNOWN_OPERATION");
  }
}
