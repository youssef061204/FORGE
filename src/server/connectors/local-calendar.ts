/**
 * A calendar file on this computer (.ics, as exported by Google Calendar,
 * Apple Calendar or Outlook). Reads events; creates and changes events in the
 * same file, which those apps can import or subscribe to.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { ConnectorInfo } from "../../core/contracts/connector";
import { sha256Hex } from "../../core/hash";
import type { Json } from "../../core/table";
import { ConnectorError, type Connector, type WriteResult } from "./types";

type Vevent = { uid: string; title: string; start: string | null; end: string | null; location: string; description: string };

const unescape = (v: string) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
const escape = (v: string) => v.replace(/\\/g, "\\\\").replace(/([,;])/g, "\\$1").replace(/\n/g, "\\n");

/** 20261201T093000Z, 20261201T093000 (local) or 20261201 (all day) to ISO. */
export function icsTime(value: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (!h) return `${y}-${mo}-${d}`;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s ?? "00"}`;
  return z ? new Date(`${iso}Z`).toISOString() : new Date(iso).toISOString();
}

function toIcs(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new ConnectorError(`"${iso}" is not a date and time`, "INVALID");
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function fold(line: string): string {
  const out: string[] = [];
  let rest = line;
  while (rest.length > 74) {
    out.push(rest.slice(0, 74));
    rest = " " + rest.slice(74);
  }
  out.push(rest);
  return out.join("\r\n");
}

export function parseIcs(text: string): Vevent[] {
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const events: Vevent[] = [];
  let cur: Partial<Vevent> | null = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") cur = {};
    else if (line === "END:VEVENT" && cur) {
      events.push({ uid: cur.uid ?? `event-${events.length + 1}`, title: cur.title ?? "", start: cur.start ?? null, end: cur.end ?? null, location: cur.location ?? "", description: cur.description ?? "" });
      cur = null;
    } else if (cur) {
      const m = /^([A-Z-]+)(;[^:]*)?:(.*)$/.exec(line);
      if (!m) continue;
      const [, key, , value] = m;
      if (key === "UID") cur.uid = value;
      else if (key === "SUMMARY") cur.title = unescape(value);
      else if (key === "DTSTART") cur.start = icsTime(value);
      else if (key === "DTEND") cur.end = icsTime(value);
      else if (key === "LOCATION") cur.location = unescape(value);
      else if (key === "DESCRIPTION") cur.description = unescape(value);
    }
  }
  return events;
}

function veventText(e: Vevent): string {
  return [
    "BEGIN:VEVENT",
    `UID:${e.uid}`,
    `DTSTAMP:${toIcs(new Date().toISOString())}`,
    `SUMMARY:${escape(e.title)}`,
    ...(e.start ? [`DTSTART:${toIcs(e.start)}`] : []),
    ...(e.end ? [`DTEND:${toIcs(e.end)}`] : []),
    ...(e.location ? [`LOCATION:${escape(e.location)}`] : []),
    ...(e.description ? [`DESCRIPTION:${escape(e.description)}`] : []),
    "END:VEVENT",
  ]
    .map(fold)
    .join("\r\n");
}

export class LocalCalendarConnector implements Connector {
  readonly id = "calendar";
  constructor(private readonly file: string) {}

  info(): ConnectorInfo {
    const ok = existsSync(this.file);
    const args = { title: { type: "string" }, start: { type: "string" }, end: { type: "string" }, location: { type: "string" } };
    return {
      id: "calendar",
      name: "Calendar (file on this computer)",
      description: `Events in ${this.file}`,
      kind: "builtin",
      status: ok ? "connected" : "error",
      mode: "live",
      setup: ok ? undefined : `The calendar file ${this.file} does not exist.`,
      operations: [
        { id: "calendar.events", kind: "read", permission: "calendar.read", description: "List calendar events (id, title, start, end, location)", inputSchema: { type: "object", properties: {} }, sideEffect: "none", provides: ["calendar.read"] },
        { id: "calendar.create", kind: "write", permission: "calendar.create", description: "Create an event (title, start, end in ISO time, optional location)", inputSchema: { type: "object", properties: args, required: ["title", "start"], additionalProperties: false }, sideEffect: "reversible", provides: ["calendar.create"] },
        { id: "calendar.update", kind: "write", permission: "calendar.update", description: "Change an existing event's title, start, end or location, selected by id", inputSchema: { type: "object", properties: { id: { type: "string" }, ...args }, required: ["id"], additionalProperties: false }, sideEffect: "reversible", provides: ["calendar.create"] },
      ],
    };
  }

  private load(): { text: string; events: Vevent[] } {
    if (!existsSync(this.file)) throw new ConnectorError(`The calendar file ${this.file} does not exist.`, "NOT_CONFIGURED");
    const text = readFileSync(this.file, "utf8");
    return { text, events: parseIcs(text) };
  }

  async read(opId: string): Promise<Record<string, Json>[]> {
    if (opId !== "calendar.events") throw new ConnectorError(`calendar has no read ${opId}`, "UNKNOWN_OPERATION");
    return this.load()
      .events.map((e) => ({ id: e.uid, title: e.title, start: e.start, end: e.end, location: e.location }))
      .sort((a, b) => String(a.start ?? "").localeCompare(String(b.start ?? "")));
  }

  async write(opId: string, args: Record<string, Json>, effectKey: string): Promise<WriteResult> {
    const { text, events } = this.load();
    if (opId === "calendar.create") {
      // The effect key fixes the UID, so a repeated event can't add a twin.
      const uid = `forge-${sha256Hex(effectKey).slice(0, 20)}@forge.local`;
      if (events.some((e) => e.uid === uid)) return { ref: uid, detail: "already created" };
      const e: Vevent = { uid, title: String(args.title), start: String(args.start), end: args.end ? String(args.end) : null, location: args.location ? String(args.location) : "", description: "" };
      const block = veventText(e);
      const next = text.includes("END:VCALENDAR") ? text.replace(/END:VCALENDAR\s*$/, `${block}\r\nEND:VCALENDAR\r\n`) : `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//FORGE//EN\r\n${block}\r\nEND:VCALENDAR\r\n`;
      writeFileSync(this.file, next);
      return { ref: uid, detail: `created "${e.title}"` };
    }
    if (opId === "calendar.update") {
      const target = events.find((e) => e.uid === String(args.id));
      if (!target) throw new ConnectorError(`There is no event with id ${String(args.id)}.`, "INVALID");
      const updated: Vevent = { ...target, ...(args.title != null ? { title: String(args.title) } : {}), ...(args.start != null ? { start: String(args.start) } : {}), ...(args.end != null ? { end: String(args.end) } : {}), ...(args.location != null ? { location: String(args.location) } : {}) };
      const blocks = text.split(/(?=BEGIN:VEVENT)/);
      const next = blocks.map((b) => (b.startsWith("BEGIN:VEVENT") && parseIcs(`BEGIN:VCALENDAR\r\n${b.split("END:VEVENT")[0]}END:VEVENT\r\nEND:VCALENDAR`)[0]?.uid === target.uid ? `${veventText(updated)}\r\n${b.split("END:VEVENT").slice(1).join("END:VEVENT").replace(/^\r?\n/, "")}` : b)).join("");
      writeFileSync(this.file, next);
      return { ref: target.uid, detail: `updated "${updated.title}"` };
    }
    throw new ConnectorError(`calendar has no operation ${opId}`, "UNKNOWN_OPERATION");
  }
}
