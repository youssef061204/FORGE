"use client";
import { useEffect, useState } from "react";
import type { ConnectorInfo } from "@/core/contracts/connector";
import { Button, Eyebrow, Panel, cx } from "./primitives";

type Settings = {
  mail?: { folder: string };
  calendar?: { file: string };
  webhook?: { url: string; kind?: "slack" | "discord"; channel?: string };
  google?: { clientId: string; clientSecret: string; refreshToken: string; gmail?: boolean; calendar?: boolean; send?: boolean };
  http?: { id: string; name: string; url: string }[];
  mcp?: { id: string; name: string; url: string }[];
};
type State = { connectors: ConnectorInfo[]; settings: Settings; egress: { loopback: number; blocked: number; external: number; byConnector: Record<string, number> }; notifications: { id: string; title: string; text: string; read: boolean; at: string }[] };

const SHOWCASE_CONNECTORS: ConnectorInfo[] = [
  { id: "notify", name: "Notifications", description: "Shows a notification on this computer.", kind: "builtin", status: "connected", mode: "live", operations: [{ id: "notify.send", kind: "write", permission: "notify.send", description: "Show a notification with a title and text", inputSchema: {}, sideEffect: "reversible" }] },
  { id: "mail", name: "Mail (folder on this computer)", description: "Your exported mail: .eml files, a Maildir or .mbox. Drafts only; nothing is sent.", kind: "builtin", status: "not_configured", mode: "live", operations: [{ id: "mail.messages", kind: "read", permission: "mail.read", description: "List messages", inputSchema: {}, sideEffect: "none" }, { id: "mail.draft", kind: "write", permission: "mail.draft", description: "Save a draft email", inputSchema: {}, sideEffect: "reversible" }] },
  { id: "calendar", name: "Calendar (file on this computer)", description: "An .ics file from Google, Apple or Outlook.", kind: "builtin", status: "not_configured", mode: "live", operations: [{ id: "calendar.events", kind: "read", permission: "calendar.read", description: "List events", inputSchema: {}, sideEffect: "none" }, { id: "calendar.create", kind: "write", permission: "calendar.create", description: "Create an event", inputSchema: {}, sideEffect: "reversible" }, { id: "calendar.update", kind: "write", permission: "calendar.update", description: "Change an event", inputSchema: {}, sideEffect: "reversible" }] },
  { id: "gmail", name: "Gmail", description: "Your inbox, through your own Google sign-in.", kind: "builtin", status: "not_configured", mode: "live", egress: ["gmail.googleapis.com"], operations: [{ id: "gmail.messages", kind: "read", permission: "gmail.read", description: "Recent inbox messages", inputSchema: {}, sideEffect: "none" }, { id: "gmail.draft", kind: "write", permission: "gmail.draft", description: "Create a draft", inputSchema: {}, sideEffect: "reversible" }] },
  { id: "gcal", name: "Google Calendar", description: "Your primary calendar, through your own Google sign-in.", kind: "builtin", status: "not_configured", mode: "live", egress: ["www.googleapis.com"], operations: [{ id: "gcal.events", kind: "read", permission: "gcal.read", description: "Events", inputSchema: {}, sideEffect: "none" }, { id: "gcal.create", kind: "write", permission: "gcal.create", description: "Create an event", inputSchema: {}, sideEffect: "reversible" }] },
  { id: "chat", name: "Slack or Discord", description: "Posts to one channel through its incoming webhook.", kind: "builtin", status: "not_configured", mode: "live", egress: ["hooks.slack.com"], operations: [{ id: "chat.post", kind: "write", permission: "chat.post", description: "Post a message", inputSchema: {}, sideEffect: "irreversible" }] },
  { id: "mcp", name: "Any MCP server", description: "Its tools become operations: read-only tools are reads, everything else needs its own grant.", kind: "mcp", status: "not_configured", mode: "live", operations: [] },
  { id: "http", name: "HTTP JSON source", description: "Rows from a JSON URL you choose. Read-only.", kind: "http", status: "not_configured", mode: "live", operations: [] },
];

function StatusDot({ status }: { status: ConnectorInfo["status"] }) {
  return <span className={cx("inline-block h-2 w-2 rounded-full", status === "connected" ? "bg-steel-hi" : status === "error" ? "bg-slag" : "bg-ash")} aria-label={status} />;
}

function ConnectorCard({ c }: { c: ConnectorInfo }) {
  return (
    <Panel className="p-5">
      <div className="flex items-center gap-2">
        <StatusDot status={c.status} />
        <h3 className="font-display text-[17px] font-semibold">{c.name}</h3>
        <span className="ml-auto text-[12px] text-faint">{c.status === "connected" ? (c.mode === "test" ? "test fixture" : "connected") : c.status === "error" ? "needs attention" : "not set up"}</span>
      </div>
      <p className="mt-1 text-[13.5px] text-dim">{c.description}</p>
      {c.setup && <p className="mt-1 text-[13px] text-[#f1a99b]">{c.setup}</p>}
      {c.operations.length > 0 && (
        <ul className="mt-3 space-y-1">
          {c.operations.map((o) => (
            <li key={o.id} className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
              <span className={cx("rounded px-1.5 font-mono text-[11px]", o.kind === "read" ? "bg-steel-deep/40 text-steel-hi" : "bg-molten/15 text-amber")}>{o.kind}</span>
              <span className="font-mono text-paper/90">{o.id}</span>
              <span className="text-faint">{o.description}</span>
              {o.kind === "write" && <span className="text-faint">· {o.sideEffect === "irreversible" ? "can't be undone" : "can be undone"}</span>}
            </li>
          ))}
        </ul>
      )}
      {!!c.egress?.length && <p className="mt-3 text-[12px] text-faint">Reaches only: {c.egress.join(", ")}</p>}
    </Panel>
  );
}

function Field({ label, value, onChange, placeholder, type = "text" }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string }) {
  return (
    <label className="grid gap-1 text-[13px]">
      <span className="text-dim">{label}</span>
      <input type={type} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className="rounded-md border border-line bg-ink px-3 py-2 font-mono text-[13px] text-paper outline-none focus:border-steel" />
    </label>
  );
}

export function ConnectorsPage({ showcase }: { showcase: boolean }) {
  const [s, setS] = useState<State>();
  const [draft, setDraft] = useState<Settings>({});
  const [msg, setMsg] = useState("");
  const load = () =>
    fetch("/api/connectors")
      .then((r) => r.json())
      .then((x: State) => {
        setS(x);
        setDraft(x.settings);
      })
      .catch(() => undefined);
  useEffect(() => {
    if (!showcase) void load();
  }, [showcase]);
  const save = async (next: Settings) => {
    setMsg("");
    const r = await fetch("/api/connectors", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings: next }) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? "Saved. Connectors were reloaded." : (j.error ?? "Could not save."));
    await load();
  };
  const connectors = showcase ? SHOWCASE_CONNECTORS : (s?.connectors ?? []);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft({ ...draft, [k]: v });
  return (
    <div className="mx-auto grid max-w-[1200px] gap-8 px-4 py-10 sm:px-6">
      <div>
        <h1 className="font-display text-4xl font-semibold">Connectors</h1>
        <p className="mt-2 max-w-3xl text-dim">
          Services a tool may read from or act on. A tool never calls a service itself: it proposes calls, and the broker makes each one only if the approved permission names that exact operation, the call fits its schema and the per-run limit, and the same event hasn&apos;t already made it. Every call leaves a receipt.
        </p>
        {s && (
          <p className="num mt-2 text-[13px] text-faint">
            Requests that left this computer: {s.egress.external}
            {Object.keys(s.egress.byConnector).length ? ` (${Object.entries(s.egress.byConnector).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""} · blocked: {s.egress.blocked}
          </p>
        )}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {connectors.map((c) => (
          <ConnectorCard key={c.id} c={c} />
        ))}
      </div>
      {showcase ? (
        <Panel className="p-5">
          <Eyebrow>Set up on your computer</Eyebrow>
          <p className="mt-2 text-[14px] text-dim">The showcase can&apos;t connect anything. Run FORGE locally to point it at a mail folder, a calendar file, a Slack or Discord webhook, a JSON source, any MCP server, or your own Google account. See docs/CONNECTORS.md.</p>
        </Panel>
      ) : (
        <Panel className="grid gap-5 p-5">
          <Eyebrow>Set up</Eyebrow>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Mail folder (.eml, Maildir or .mbox)" value={draft.mail?.folder ?? ""} placeholder="C:\\Users\\me\\Mail" onChange={(v) => set("mail", v ? { folder: v } : undefined)} />
            <Field label="Calendar file (.ics)" value={draft.calendar?.file ?? ""} placeholder="C:\\Users\\me\\calendar.ics" onChange={(v) => set("calendar", v ? { file: v } : undefined)} />
            <Field label="Slack or Discord incoming webhook" value={draft.webhook?.url ?? ""} placeholder="https://hooks.slack.com/services/…" onChange={(v) => set("webhook", v ? { url: v } : undefined)} />
            <Field label="MCP server URL (Streamable HTTP)" value={draft.mcp?.[0]?.url ?? ""} placeholder="http://127.0.0.1:8080/mcp" onChange={(v) => set("mcp", v ? [{ id: "mcp", name: "MCP server", url: v }] : undefined)} />
            <Field label="JSON source URL" value={draft.http?.[0]?.url ?? ""} placeholder="https://status.example.com/api/incidents.json" onChange={(v) => set("http", v ? [{ id: "source", name: "JSON source", url: v }] : undefined)} />
          </div>
          <div className="grid gap-3 border-t border-line pt-4">
            <p className="text-[13.5px] text-dim [overflow-wrap:anywhere]">
              Gmail and Google Calendar use <span className="text-paper">your own</span> Google Cloud OAuth client (type &quot;Desktop app&quot;, redirect <code className="font-mono">http://127.0.0.1:3110/api/connectors/google</code>). FORGE ships no credentials and stores the token only in its local database.
            </p>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Google client id" value={draft.google?.clientId ?? ""} onChange={(v) => set("google", { clientSecret: "", refreshToken: "", ...draft.google, clientId: v })} />
              <Field label="Google client secret" type="password" value={draft.google?.clientSecret ?? ""} onChange={(v) => set("google", { clientId: "", refreshToken: "", ...draft.google, clientSecret: v })} />
            </div>
            <label className="flex items-center gap-2 text-[13px] text-dim">
              <input type="checkbox" checked={draft.google?.send === true} onChange={(e) => draft.google && set("google", { ...draft.google, send: e.target.checked })} />
              Also offer sending email (gmail.send). Every tool that sends still needs its own approval.
            </label>
            {draft.google?.clientId && (
              <a href="/api/connectors/google?start=1" className="text-[13.5px] text-amber hover:underline">
                {draft.google.refreshToken ? "Signed in. Sign in again →" : "Save, then sign in with Google →"}
              </a>
            )}
          </div>
          <div className="flex items-center gap-3">
            <Button onClick={() => void save(draft)}>Save connectors</Button>
            {msg && <span className="text-[13px] text-dim">{msg}</span>}
          </div>
        </Panel>
      )}
      {!showcase && s && (
        <Panel className="p-5">
          <Eyebrow>Notifications</Eyebrow>
          {s.notifications.length ? (
            <ul className="mt-3 divide-y divide-line">
              {s.notifications.map((n) => (
                <li key={n.id} className="grid gap-0.5 py-2 text-[13.5px] sm:grid-cols-[200px_1fr_auto] sm:gap-4">
                  <span className="font-medium">{n.title}</span>
                  <span className="text-dim">{n.text}</span>
                  <span className="num text-[12px] text-faint">{new Date(n.at).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[13.5px] text-dim">None yet. Tools that notify show up here.</p>
          )}
        </Panel>
      )}
    </div>
  );
}
