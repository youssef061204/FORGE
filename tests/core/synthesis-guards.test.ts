import { describe, expect, it } from "vitest";
import { profileTable, schemaOf } from "../../src/core/profile";
import { compileRecipe, runPlan } from "../../src/core/recipe/engine";
import { recipeJsonSchema, recipeSchema, type Recipe } from "../../src/core/recipe/schema";
import { allowedSteps, readIntent } from "../../src/core/synth/intent";
import { draftSystem } from "../../src/core/synth/prompt";
import { repairDraft, repairFrom } from "../../src/core/synth/repair";
import { findReusable } from "../../src/core/synth/reuse";
import type { Row, Table } from "../../src/core/table";
import { findCounterexamples } from "../../src/core/verify/counterexamples";
import { clockVariants } from "../../src/core/verify/variants";

const NOW = "2027-05-04T09:00:00Z";
const table = (rows: Row[]): Table => ({ columns: Object.keys(rows[0]), rows });
const recipe = (r: unknown) => recipeSchema.parse(r) as Recipe;
const plan = (r: Recipe, tables: Record<string, Table>, ops = ["notify.send"]) =>
  compileRecipe(r, Object.fromEntries(Object.entries(tables).map(([k, t]) => [k, schemaOf(profileTable(t))])), {
    now: NOW,
    actions: ops.map((op) => ({ op, required: [], properties: ["text", "title", "id"], description: "" })) as never,
  });
const file = (r: Recipe, tables: Record<string, Table>) => {
  const o = runPlan(plan(r, tables), tables, { now: NOW }).outputs[0];
  return o.kind === "file" ? o.text : "";
};
const notify = (steps: unknown[], text: string) => recipe({ inputs: [{ slot: "t", format: "json" }], steps, outputs: [{ kind: "action", op: "notify.send", args: { text } }] });
const save = (steps: unknown[], columns?: string[]) => recipe({ inputs: [{ slot: "t", format: "csv" }], steps, outputs: [{ kind: "file", name: "out.csv", format: "csv", columns }] });
const check = (request: string, r: Recipe, t: Table) => findCounterexamples({ request, intent: readIntent(request), recipe: r, plan: plan(r, { t }), inputs: { t }, now: NOW });
const failed = (request: string, r: Recipe, t: Table) => check(request, r, t).filter((p) => !p.passed);

describe("reading what a request asks to do", () => {
  const effects = (text: string) => readIntent(text).effects;
  it("separates telling me about emails from sending them", () => {
    expect(effects("Notify me about each unread email from my landlord")).toEqual(["email.read"]);
    expect(effects("Send an email to every guest in rsvp.csv")).toContain("email.send");
    expect(effects("Draft an email to every guest in rsvp.csv")).not.toContain("email.send");
  });
  it("does not read a file name as an instruction", () => {
    expect(effects("Post the totals from expenses.csv to our Slack channel")).toContain("chat.post");
  });
  it("knows what no recipe can do", () => {
    expect(readIntent("Translate notes.txt into French").outOfScope).toBeTruthy();
    expect(readIntent("Count the lines in notes.txt").outOfScope).toBeUndefined();
  });
  it("offers only steps the wording supports", () => {
    const plain = allowedSteps("Total the hours per person", readIntent("Total the hours per person"), { count: 1, text: false, lists: false });
    expect(plain).not.toEqual(expect.arrayContaining(["join"]));
    expect(plain).not.toContain("unseen");
    const clash = "Which bookings overlap?";
    expect(allowedSteps(clash, readIntent(clash), { count: 1, text: false, lists: false })).toContain("overlaps");
  });
  it("describes exactly the steps the grammar accepts", () => {
    const schema = JSON.stringify(recipeJsonSchema(["t"], [], { steps: ["filter", "sort"], maxSteps: 4 }));
    expect(schema).toContain('"maxItems":4');
    expect(schema).not.toContain('"overlaps"');
    expect(draftSystem(["filter", "sort"])).not.toContain('"op":"overlaps"');
    expect(draftSystem(["filter", "sort"])).toContain('"op":"filter"');
  });
});

describe("host repairs", () => {
  const people = table([
    { "full name": "Ada Byron", team: "x", pay: "10" },
    { "full name": "Kay Mc", team: "x", pay: "30" },
    { "full name": "Bo Li", team: "y", pay: "20" },
  ]);
  const ctx = (request: string, tables: Record<string, Table>) => ({ request, intent: readIntent(request), tables, actions: ["notify.send"] });

  it("fills a template with the row's own values", () => {
    const t = table([{ id: 1, name: "Fern" }]);
    const r = repairDraft(notify([], "'{name} is dry'"), ctx("Notify me about each plant", { t })).recipe;
    const o = runPlan(plan(r, { t }), { t }, { now: NOW }).outputs[0];
    expect(o.kind === "action" && o.calls[0].args.text).toBe("Fern is dry");
  });
  it("keeps the whole row that holds the highest value", () => {
    const { recipe: r, notes } = repairDraft(save([{ op: "summarize", by: ["team"], set: { pay: "max(num(pay))", "full name": "first(`full name`)" } }], ["team", "full name", "pay"]), ctx("Who earns the most in each team?", { t: people }));
    expect(file(r, { t: people })).toBe("team,full name,pay\nx,Kay Mc,30\ny,Bo Li,20\n");
    expect(notes.join()).toMatch(/whole row/);
  });
  it("turns an inline grouping into one", () => {
    const r = repairDraft(save([{ op: "summarize", set: { all: "sum(num(pay))", mine: "sum(num(pay)) by team" } }, { op: "derive", set: { share: "round(mine / all * 100, 1)" } }], ["team", "share"]), ctx("Each team's share of pay", { t: people })).recipe;
    expect(file(r, { t: people })).toBe("team,share\nx,66.7\ny,33.3\n");
  });
  it("leaves a sound program alone", () => {
    const good = save([{ op: "filter", where: "num(pay) > 15" }]);
    expect(repairDraft(good, ctx("Rows with pay over 15", { t: people })).notes).toEqual([]);
  });
  it("gives up when there is no single reading", () => {
    expect(repairFrom(save([{ op: "filter", where: "salary > 1" }]), { code: "NAME", where: "steps[0]", step: 0, message: 'unknown column "salary"' } as never, { t: people })).toBeUndefined();
  });
});

describe("counterexamples", () => {
  const stock = table([
    { id: "a", item: "Bolts", units: 2, min: 5 },
    { id: "b", item: "Nuts", units: 9, min: 5 },
    { id: "c", item: "Pins", units: 3, min: 5 },
  ]);
  it("rejects a leftover placeholder", () => {
    expect(failed("Notify me about low items", notify([], "concat('Low: $item ', id)"), stock)[0]).toMatchObject({ name: "Every text is filled in", fatal: true });
  });
  it("rejects the same message for every row, unless the words were given", () => {
    expect(failed("Notify me about low items", notify([], "'Something is low'"), stock)[0]?.name).toMatch(/depend on their row/);
    expect(failed("Notify me 'check the shelf' for low items", notify([], "'check the shelf'"), stock)).toEqual([]);
  });
  it("rejects a written date where the clock is meant", () => {
    const t = table([{ id: "1", due: "2027-05-01" }, { id: "2", due: "2027-06-01" }]);
    expect(failed("Save the overdue rows", save([{ op: "filter", where: "due < '2027-05-04'" }]), t)[0]?.name).toBe("Follows the clock");
    expect(failed("Save the overdue rows", save([{ op: "filter", where: "days_until(due) < 0" }]), t)).toEqual([]);
  });
  it("replays a monitor on the same data and expects silence", () => {
    const request = "Tell me once about each item with fewer than 5 units";
    expect(failed(request, notify([{ op: "filter", where: "units < 5" }], "item"), stock).map((p) => p.name)).toContain("Acts once per item");
    expect(failed(request, notify([{ op: "filter", where: "units < 5" }, { op: "unseen", by: ["id"] }], "item"), stock)).toEqual([]);
  });
  it("shows the smallest change a program ignores", () => {
    const out = failed("Save items whose units are below their minimum units", save([{ op: "filter", where: "item != 'Nuts'" }], ["item"]), stock);
    expect(out[0]).toMatchObject({ name: "Uses units", fatal: false });
    expect(out[0].example?.change).toMatch(/^units: 2 → /);
  });
  it("holds a call to the wording the request spells out", () => {
    const request = "Notify me about each item with the text '<item> is low'";
    expect(failed(request, notify([], "concat('\"', item, '\" is low')"), stock).map((p) => p.name)).toContain("Uses the wording asked for");
    expect(failed(request, notify([], "concat(item, ' is low')"), stock)).toEqual([]);
  });
  it("notices words lost in a split", () => {
    const t = table([{ whole: "Ann Lee" }, { whole: "Jo Ann Ray" }]);
    const r = save([{ op: "derive", set: { a: "split_part(whole, ' ', 1)", b: "split_part(whole, ' ', -1)" } }, { op: "select", columns: ["a", "b"] }]);
    expect(failed("Split whole into a and b", r, t).some((p) => /keeps every word/.test(p.name))).toBe(true);
  });
  it("moves the clock and the edges of a time rule", () => {
    const v = clockVariants({ t: table([{ id: 1, due: "2027-05-04" }]) }, NOW, true);
    expect(v.map((x) => x.id)).toEqual(["tomorrow", "next-month", "edges"]);
    expect(v[0].now).toBe("2027-05-05T09:00:00.000Z");
    expect(clockVariants({ t: stock }, NOW, true)).toEqual([]);
  });
});

describe("reusing an installed tool", () => {
  const tools = [{ toolId: "1", name: "Overdue invoices", description: "Lists unpaid invoices past their date", request: "list the overdue invoices in invoices.csv", recipe: save([{ op: "filter", where: "days_until(due) < 0" }]) }];
  it("matches the same job in other words, and nothing wider", () => {
    expect(findReusable("Show me the invoices that are overdue", tools, ["invoices.csv"])).toBeTruthy();
    expect(findReusable("Email the overdue invoices to finance", tools, ["invoices.csv"])).toBeUndefined();
    expect(findReusable("List invoices above 500", tools, ["invoices.csv"])).toBeUndefined();
  });
});
