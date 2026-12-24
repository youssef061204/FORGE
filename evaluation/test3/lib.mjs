// Fixtures and helpers for test set 3. Nothing here imports FORGE: expected
// values come from plain JavaScript written per task in make.mjs.
const S = (props = {}, required = []) => ({ type: "object", properties: props, required, additionalProperties: false });
const str = { type: "string" };

export const notify = () => ({
  id: "notify", name: "Notifications", status: "connected", capabilities: ["notify.local"],
  description: "Shows a notification on this computer.",
  operations: [{ id: "notify.send", kind: "write", permission: "notify.send", description: "Show a notification with a title and text", inputSchema: S({ title: str, text: str }, ["text"]), effect: { kind: "append", collection: "sent" } }],
  collections: { sent: [] },
});
export const mail = (messages, { drafts = false, status = "connected" } = {}) => ({
  id: "mail", name: "Mail", status, capabilities: drafts ? ["email.read", "email.draft"] : ["email.read"],
  description: "Your mailbox.",
  operations: [
    { id: "mail.messages", kind: "read", permission: "mail.read", description: "List messages in the inbox (id, from, to, subject, date, unread, body)", inputSchema: S(), result: { collection: "messages" } },
    ...(drafts ? [{ id: "mail.draft", kind: "write", permission: "mail.draft", description: "Save a draft email (to, subject, body); it is not sent", inputSchema: S({ to: str, subject: str, body: str }, ["to", "subject", "body"]), effect: { kind: "append", collection: "drafts" } }] : []),
  ],
  collections: { messages, ...(drafts ? { drafts: [] } : {}) },
});
export const calendar = (events, { write = false, status = "connected" } = {}) => ({
  id: "calendar", name: "Calendar", status, capabilities: write ? ["calendar.read", "calendar.create"] : ["calendar.read"],
  description: "Your calendar.",
  operations: [
    { id: "calendar.events", kind: "read", permission: "calendar.read", description: "List calendar events (id, title, start, end, location)", inputSchema: S(), result: { collection: "events" } },
    ...(write
      ? [
          { id: "calendar.create", kind: "write", permission: "calendar.create", description: "Create an event (title, start, end in ISO time)", inputSchema: S({ title: str, start: str, end: str }, ["title", "start"]), effect: { kind: "append", collection: "events" } },
          { id: "calendar.update", kind: "write", permission: "calendar.update", description: "Change an existing event's title, start or end, selected by id", inputSchema: S({ id: str, title: str, start: str, end: str }, ["id"]), effect: { kind: "update", collection: "events", key: "id" } },
        ]
      : []),
  ],
  collections: { events },
});
export const chat = () => ({
  id: "chat", name: "Team chat", status: "connected", capabilities: ["chat.post"],
  description: "Posts to the team channel.",
  operations: [{ id: "chat.post", kind: "write", permission: "chat.post", description: "Post a message (text) to the team channel", inputSchema: S({ text: str }, ["text"]), effect: { kind: "append", collection: "posts" } }],
  collections: { posts: [] },
});
export const api = (id, name, collection, rows, description, update) => ({
  id, name, status: "connected", capabilities: [`${id}.read`], description,
  operations: [
    { id: `${id}.${collection}`, kind: "read", permission: `${id}.read`, description: `List ${collection}`, inputSchema: S(), result: { collection } },
    ...(update ? [{ id: `${id}.update`, kind: "write", permission: `${id}.update`, description: `Change one of the ${collection}, selected by id (${update.join(", ")})`, inputSchema: S({ id: str, ...Object.fromEntries(update.map((u) => [u, str])) }, ["id"]), effect: { kind: "update", collection, key: "id" } }] : []),
  ],
  collections: { [collection]: rows },
});

const cell = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
/** "a,b\n1,2" to row objects of strings. No quoting: fixture text here never needs it. */
export const parse = (text, d = ",") => { const [h, ...r] = text.trim().split("\n").map((l) => l.split(d)); return r.map((c) => Object.fromEntries(h.map((k, i) => [k, c[i]]))); };
export const csv = (name, text) => ({ name, format: name.endsWith(".tsv") ? "tsv" : "csv", text: text.trim() + "\n" });
export const json = (name, value) => ({ name, format: "json", text: JSON.stringify(value, null, 2) });
export const txt = (name, text) => ({ name, format: "text", text: text.trim() + "\n" });
export const rows = (columns, list) => [columns, ...list.map((r) => (Array.isArray(r) ? r : columns.map((c) => r[c])).map((v) => String(v ?? "")))];
export const sum = (list, f = (x) => x) => Number(list.reduce((s, x) => s + Number(f(x)), 0).toFixed(6));
export const by = (list, f) => { const m = new Map(); for (const x of list) { const k = f(x); m.set(k, [...(m.get(k) ?? []), x]); } return m; };
export const round = (x, n = 0) => Math.round((x + Number.EPSILON) * 10 ** n) / 10 ** n;
export const mins = (a, b) => (Date.parse(b) - Date.parse(a)) / 60000;
export const dayDiff = (a, b) => (Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 86400000;
export const clash = (a, b) => Date.parse(a.start) < Date.parse(b.end) && Date.parse(b.start) < Date.parse(a.end);
export { cell };
