import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultGrants, passportFor, type Grant } from "../../src/core/contracts/passport";
import { recipeSchema, type Recipe } from "../../src/core/recipe/schema";
import { recipeHash } from "../../src/core/synth/crucible";
import { Broker, Denied } from "../../src/server/broker/broker";
import { Bus } from "../../src/server/bus";
import { FixtureConnector, type FixtureSpec } from "../../src/server/connectors/fixture";
import { ConnectorHub } from "../../src/server/connectors/hub";
import { LocalCalendarConnector, parseIcs } from "../../src/server/connectors/local-calendar";
import { LocalMailConnector } from "../../src/server/connectors/local-mail";
import { parseMail } from "../../src/server/connectors/mail-parse";
import { connectorFetch, EgressBlocked } from "../../src/server/egress";
import { SandboxPool } from "../../src/server/sandbox/pool";
import { openDatabase } from "../../src/server/store/db";
import { Repo } from "../../src/server/store/repo";

const S = (props: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties: props, required, additionalProperties: false });
const desk = (): FixtureSpec => ({
  id: "desk",
  name: "Helpdesk",
  description: "tickets",
  status: "connected",
  capabilities: ["desk.read", "notify.local"],
  operations: [
    { id: "desk.tickets", kind: "read", permission: "desk.read", description: "List tickets", inputSchema: S({}), result: { collection: "tickets" } },
    { id: "desk.note", kind: "write", permission: "desk.note", description: "Add a note", inputSchema: S({ text: { type: "string" } }, ["text"]), effect: { kind: "append", collection: "notes" } },
    { id: "desk.close", kind: "write", permission: "desk.close", description: "Close a ticket", inputSchema: S({ id: { type: "string" }, status: { type: "string" } }, ["id"]), effect: { kind: "update", collection: "tickets", key: "id" } },
  ],
  collections: { tickets: [{ id: "T1", title: "Printer", status: "open" }, { id: "T2", title: "VPN", status: "closed" }], notes: [] },
});

let pool: SandboxPool;
beforeAll(() => {
  pool = new SandboxPool(1);
});
afterAll(async () => {
  await pool.close();
});

function setup(recipe: Recipe, mutate?: (g: Grant[]) => Grant[]) {
  const repo = new Repo(openDatabase(":memory:"));
  const bus = new Bus();
  const hub = new ConnectorHub(repo, bus);
  const fx = new FixtureConnector(desk());
  hub.register(fx);
  const broker = new Broker(repo, pool, bus, hub);
  const ops = hub.list().flatMap((c) => c.operations);
  const parsed = recipeSchema.parse(recipe);
  let grants = defaultGrants(parsed, {}, ops);
  if (mutate) grants = mutate(grants);
  const { tool } = repo.install({ name: "t", description: "t", requestKey: "t", hash: recipeHash(parsed), recipe: parsed, english: [], passport: passportFor(grants), grants, examples: [], buildId: "b", fileIds: [] });
  return { repo, hub, fx, broker, toolId: tool.id };
}

const monitor: Recipe = {
  inputs: [{ slot: "tickets", format: "json", source: "desk.tickets" }],
  steps: [{ op: "filter", where: "status == 'open'" }, { op: "unseen", by: ["id"] }],
  outputs: [{ kind: "action", op: "notify.send", args: { text: "title" } }],
};

describe("connectors through the broker", () => {
  it("reads through a grant, notifies once per item, and never repeats an event", async () => {
    const { repo, fx, broker, toolId } = setup(monitor);
    const first = await broker.run(toolId, [], { eventKey: "e1" });
    expect(first.calls.map((c) => [c.status, c.args.text])).toEqual([["committed", "Printer"]]);
    expect(repo.notifications().map((n) => n.text)).toEqual(["Printer"]);
    // Same event again: deduplicated, nothing new.
    const again = await broker.run(toolId, [], { eventKey: "e1" });
    expect(again.deduplicated).toBe(true);
    // A new ticket arrives; the next tick tells only about it.
    fx.replace("tickets", [...fx.collections.tickets, { id: "T3", title: "Laptop", status: "open" }]);
    const second = await broker.run(toolId, [], { eventKey: "e2" });
    expect(second.calls.map((c) => c.args.text)).toEqual(["Laptop"]);
    const third = await broker.run(toolId, [], { eventKey: "e3" });
    expect(third.calls).toEqual([]);
    expect(repo.notifications().map((n) => n.text).sort()).toEqual(["Laptop", "Printer"]);
  });

  it("refuses a call the tool was never granted, with a receipt", async () => {
    const { repo, broker, toolId } = setup(monitor, (g) => g.filter((x) => x.kind !== "call"));
    const out = await broker.run(toolId, [], { eventKey: "x" });
    expect(out.calls[0].status).toBe("denied");
    expect(repo.notifications()).toEqual([]);
    expect(repo.receipts(toolId).some((r) => r.status === "denied" && r.detail.includes("never granted"))).toBe(true);
    // Memory did not advance past an effect that never happened.
    expect(repo.seen(toolId)).toEqual({});
  });

  it("refuses a read whose grant names a different operation", async () => {
    const { broker, toolId } = setup(monitor, (g) => g.map((x) => (x.kind === "read" ? { ...x, op: "desk.other" } : x)));
    await expect(broker.run(toolId, [], { eventKey: "y" })).rejects.toBeInstanceOf(Denied);
  });

  it("refuses every call when a run proposes more than the cap", async () => {
    const many: Recipe = { inputs: [{ slot: "tickets", format: "json", source: "desk.tickets" }], steps: [], outputs: [{ kind: "action", op: "desk.note", args: { text: "title" } }] };
    const { fx, broker, toolId } = setup(many, (g) => g.map((x) => (x.kind === "call" ? { ...x, maxCalls: 1 } : x)));
    const out = await broker.run(toolId, [], { eventKey: "z" });
    expect(out.calls).toHaveLength(1);
    expect(out.calls[0].detail).toMatch(/allowance; none were made/);
    expect(fx.log).toEqual([]);
  });

  it("refuses a malformed call without touching the service", async () => {
    const bad: Recipe = { inputs: [{ slot: "tickets", format: "json", source: "desk.tickets" }], steps: [], outputs: [{ kind: "action", op: "desk.note", args: { text: "num(1) + 1" } }] };
    const { fx, broker, toolId } = setup(bad);
    const out = await broker.run(toolId, [], { eventKey: "m" });
    expect(out.calls.every((c) => c.status === "denied")).toBe(true);
    expect(fx.log).toEqual([]);
  });

  it("updates exactly the selected row", async () => {
    const close: Recipe = { inputs: [{ slot: "tickets", format: "json", source: "desk.tickets" }], steps: [{ op: "filter", where: "status == 'open'" }], outputs: [{ kind: "action", op: "desk.close", args: { id: "id", status: "'closed'" } }] };
    const { fx, broker, toolId } = setup(close);
    await broker.run(toolId, [], { eventKey: "c" });
    expect(fx.collections.tickets.map((t) => t.status)).toEqual(["closed", "closed"]);
  });

  it("states connector reads and calls in the passport", () => {
    const hub = new ConnectorHub();
    hub.register(new FixtureConnector(desk()));
    const grants = defaultGrants(recipeSchema.parse(monitor), {}, [...hub.list().flatMap((c) => c.operations), { id: "notify.send", kind: "write", permission: "notify.send", description: "Show a notification", inputSchema: S({ text: { type: "string" } }, ["text"]), sideEffect: "reversible" }]);
    const text = passportFor(grants).can.map((c) => c.text);
    expect(text.some((t) => t.includes("desk.read"))).toBe(true);
    expect(text.some((t) => t.includes("notify.send") && t.includes("at most 50"))).toBe(true);
    expect(text.some((t) => t.startsWith("Remember"))).toBe(true);
  });
});

describe("local mail and calendar", () => {
  it("reads .eml files with encoded subjects and multipart bodies", async () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-mail-"));
    writeFileSync(join(dir, "a.eml"), "From: Dana <Dana@Work.test>\r\nTo: me@home.test\r\nSubject: =?utf-8?B?T3JkZXIg4pyTIHNoaXBwZWQ=?=\r\nDate: Mon, 30 Nov 2026 08:00:00 +0000\r\nContent-Type: multipart/alternative; boundary=\"b\"\r\n\r\n--b\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nOn its way =E2=80=94 soon\r\n--b--\r\n");
    const rows = await new LocalMailConnector(dir).read("mail.messages");
    expect(rows[0]).toMatchObject({ from: "dana@work.test", from_name: "Dana", subject: "Order ✓ shipped", date: "2026-11-30T08:00:00.000Z", body: "On its way — soon" });
    expect(parseMail("Subject: hi\n\nbody").subject).toBe("hi");
  });

  it("saves one draft per effect key and never sends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-mail-"));
    const mail = new LocalMailConnector(dir);
    const a = await mail.write("mail.draft", { to: "x@y.test", subject: "Re: hi", body: "Thanks" }, "k1");
    const b = await mail.write("mail.draft", { to: "x@y.test", subject: "Re: hi", body: "Thanks" }, "k1");
    expect(a.ref).toBe(b.ref);
    expect(readFileSync(a.ref!, "utf8")).toContain("X-FORGE-Draft: yes");
  });

  it("round-trips events through an .ics file", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "forge-cal-")), "cal.ics");
    writeFileSync(file, "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:e1\r\nSUMMARY:Sync\\, weekly\r\nDTSTART:20261201T130000Z\r\nDTEND:20261201T140000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n");
    const cal = new LocalCalendarConnector(file);
    expect(await cal.read("calendar.events")).toEqual([{ id: "e1", title: "Sync, weekly", start: "2026-12-01T13:00:00.000Z", end: "2026-12-01T14:00:00.000Z", location: "" }]);
    await cal.write("calendar.create", { title: "Atlas due", start: "2026-12-03T17:00:00Z" }, "k");
    await cal.write("calendar.create", { title: "Atlas due", start: "2026-12-03T17:00:00Z" }, "k");
    await cal.write("calendar.update", { id: "e1", title: "Team sync" }, "u");
    const events = parseIcs(readFileSync(file, "utf8"));
    expect(events.map((e) => e.title)).toEqual(["Team sync", "Atlas due"]);
  });
});

describe("connector egress", () => {
  it("reaches only hosts an enabled connector declared, over https", async () => {
    await expect(connectorFetch("nobody", "https://example.com/")).rejects.toBeInstanceOf(EgressBlocked);
    const hub = new ConnectorHub();
    hub.register({ id: "web", info: () => ({ id: "web", name: "w", description: "", kind: "http", status: "connected", mode: "live", egress: ["api.example.test"], operations: [] }), read: async () => [], write: async () => ({ detail: "" }) });
    await expect(connectorFetch("web", "https://evil.example.test/")).rejects.toBeInstanceOf(EgressBlocked);
    await expect(connectorFetch("web", "http://api.example.test/")).rejects.toBeInstanceOf(EgressBlocked);
    hub.unregister("web");
    await expect(connectorFetch("web", "https://api.example.test/")).rejects.toBeInstanceOf(EgressBlocked);
  });
});
