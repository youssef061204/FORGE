/**
 * Mail from a folder on this computer: .eml files, a Maildir (new/ is
 * unread), or .mbox files, as exported by most mail apps. Drafts are written
 * as .eml files into Drafts/ in that folder; nothing is ever sent.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ConnectorInfo } from "../../core/contracts/connector";
import { sha256Hex } from "../../core/hash";
import type { Json } from "../../core/table";
import { formatMail, parseMail, splitMbox } from "./mail-parse";
import { ConnectorError, type Connector, type WriteResult } from "./types";

const MAX_MESSAGES = 2000;

export class LocalMailConnector implements Connector {
  readonly id = "mail";
  constructor(private readonly folder: string) {}

  info(): ConnectorInfo {
    const ok = existsSync(this.folder);
    return {
      id: "mail",
      name: "Mail (folder on this computer)",
      description: `Messages in ${this.folder}`,
      kind: "builtin",
      status: ok ? "connected" : "error",
      mode: "live",
      setup: ok ? undefined : `The folder ${this.folder} does not exist.`,
      operations: [
        { id: "mail.messages", kind: "read", permission: "mail.read", description: "List messages in the inbox (id, from, from_name, to, subject, date, unread, body)", inputSchema: { type: "object", properties: {} }, sideEffect: "none", provides: ["email.read"] },
        {
          id: "mail.draft",
          kind: "write",
          permission: "mail.draft",
          description: "Save a draft email (to, subject, body); it is not sent",
          inputSchema: { type: "object", properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } }, required: ["to", "subject", "body"], additionalProperties: false },
          sideEffect: "reversible",
          provides: ["email.draft"],
        },
      ],
    };
  }

  private files(): { path: string; unread: boolean }[] {
    const out: { path: string; unread: boolean }[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 3 || out.length > MAX_MESSAGES) return;
      for (const name of readdirSync(dir)) {
        if (name === "Drafts" || name.startsWith(".")) continue;
        const p = join(dir, name);
        const st = statSync(p);
        if (st.isDirectory()) walk(p, depth + 1);
        else if (/\.(eml|mbox)$/i.test(name) || basename(dir) === "new" || basename(dir) === "cur") out.push({ path: p, unread: basename(dir) === "new" || (basename(dir) === "cur" ? !/:2,[A-Z]*S/.test(name) : false) });
      }
    };
    walk(this.folder, 0);
    return out;
  }

  async read(opId: string): Promise<Record<string, Json>[]> {
    if (opId !== "mail.messages") throw new ConnectorError(`mail has no read ${opId}`, "UNKNOWN_OPERATION");
    if (!existsSync(this.folder)) throw new ConnectorError(`The mail folder ${this.folder} does not exist.`, "NOT_CONFIGURED");
    const rows: Record<string, Json>[] = [];
    for (const f of this.files()) {
      const text = readFileSync(f.path, "utf8");
      const raws = /\.mbox$/i.test(f.path) ? splitMbox(text) : [text];
      raws.forEach((raw, i) => {
        const m = parseMail(raw);
        const id = m.messageId ?? `${basename(f.path)}${raws.length > 1 ? `#${i}` : ""}`;
        rows.push({ id, from: m.from, from_name: m.fromName, to: m.to, subject: m.subject, date: m.date, unread: f.unread || /x-status:\s*$/im.test(raw), body: m.body });
      });
    }
    // Newest first, as a mail app shows them.
    rows.sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")));
    return rows.slice(0, MAX_MESSAGES);
  }

  async write(opId: string, args: Record<string, Json>, effectKey: string): Promise<WriteResult> {
    if (opId !== "mail.draft") throw new ConnectorError(`mail has no operation ${opId}`, "UNKNOWN_OPERATION");
    const dir = join(this.folder, "Drafts");
    mkdirSync(dir, { recursive: true });
    // The effect key names the file, so a repeated event rewrites nothing new.
    const id = sha256Hex(effectKey).slice(0, 16);
    const path = join(dir, `forge-${id}.eml`);
    if (!existsSync(path)) writeFileSync(path, formatMail({ from: "me", to: String(args.to), subject: String(args.subject), body: String(args.body), date: new Date(), messageId: `${id}@forge.local` }));
    return { ref: path, detail: `draft to ${String(args.to)} saved in Drafts` };
  }
}
