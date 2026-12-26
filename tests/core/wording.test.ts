import { describe, expect, it } from "vitest";
import { profileTable, schemaOf } from "../../src/core/profile";
import { compileRecipe, runPlan } from "../../src/core/recipe/engine";
import { recipeSchema, type Recipe } from "../../src/core/recipe/schema";
import { allowedSteps, readIntent } from "../../src/core/synth/intent";
import { repairByWording } from "../../src/core/synth/wording";
import type { Row, Table } from "../../src/core/table";
import { namedColumns } from "../../src/core/verify/properties";

const NOW = "2027-05-04T09:00:00Z";
const table = (rows: Row[]): Table => ({ columns: Object.keys(rows[0]), rows });
const build = (steps: unknown[], output: Record<string, unknown> = {}) =>
  recipeSchema.parse({ inputs: [{ slot: "t", format: "csv" }], steps, outputs: [{ kind: "file", name: "out.csv", format: "csv", ...output }] }) as Recipe;
const call = (steps: unknown[], args: Record<string, string>, op = "notify.send") =>
  recipeSchema.parse({ inputs: [{ slot: "t", format: "csv" }], steps, outputs: [{ kind: "action", op, args }] }) as Recipe;
const repair = (request: string, r: Recipe, t: Table) => repairByWording(r, { request, intent: readIntent(request), tables: { t } }).recipe;
function run(r: Recipe, t: Table) {
  const plan = compileRecipe(r, { t: schemaOf(profileTable(t)) }, { now: NOW, actions: [{ op: "notify.send", required: [], properties: ["text", "title", "body"], description: "" }] as never });
  const o = runPlan(plan, { t }, { now: NOW }).outputs[0];
  return o.kind === "file" ? (o.format === "csv" ? o.text.trim().split("\n") : o.value) : o.kind === "action" ? o.calls.map((c) => c.args) : undefined;
}
const after = (request: string, r: Recipe, t: Table) => run(repair(request, r, t), t);

const bills = table([
  { bill: "gas", due: "2027-05-01", paid: "no", amount: "10" },
  { bill: "rent", due: "2027-05-06", paid: "no", amount: "30" },
  { bill: "phone", due: "2027-06-20", paid: "yes", amount: "20" },
]);

describe("time in the direction the words say", () => {
  it("past their date means before today", () => {
    expect(after("Which bills are past their due date?", build([{ op: "filter", where: "days_between(now(), due) > 0" }, { op: "select", columns: ["bill"] }]), bills)).toEqual(["bill", "gas"]);
  });
  it("within the next days leaves out what has passed", () => {
    expect(after("Bills due within the next 7 days", build([{ op: "filter", where: "days_between(today(), due) <= 7" }, { op: "select", columns: ["bill"] }]), bills)).toEqual(["bill", "rent"]);
  });
  it("keeps the overdue ones when the request wants both", () => {
    const r = build([{ op: "filter", where: "days_between(today(), due) <= 7" }]);
    expect(repair("Bills that are overdue or due within the next 7 days", r, bills)).toEqual(r);
  });
  it("does not touch a lower limit the draft already has", () => {
    const r = build([{ op: "filter", where: "days_between(today(), due) >= 2 and days_between(today(), due) <= 7" }]);
    expect(repair("Bills due within the next 7 days but not before 2 days from now", r, bills)).toEqual(r);
  });
  it("days until a date count down", () => {
    expect(after("Add wait, the days until due", build([{ op: "derive", set: { wait: "days_between(due, today())" } }, { op: "select", columns: ["wait"] }]), bills)).toEqual(["wait", "-3", "2", "47"]);
  });
  it("x minutes after y runs from y to x", () => {
    const t = table([{ stop: "A", timetable: "2027-05-04T08:00:00Z", arrived: "2027-05-04T08:09:00Z" }]);
    expect(after("List stops where arrived is more than 5 minutes after timetable", build([{ op: "filter", where: "minutes_between(arrived, timetable) > 5" }, { op: "select", columns: ["stop"] }]), t)).toEqual(["stop", "A"]);
  });
  it("finds weekends from the date itself", () => {
    const t = table([{ shift: "x", day: "2027-05-08" }, { shift: "y", day: "2027-05-10" }]);
    expect(after("Shifts on a Saturday or Sunday", build([{ op: "filter", where: "matches(day, 'Saturday|Sunday')" }, { op: "select", columns: ["shift"] }]), t)).toEqual(["shift", "x"]);
  });
  it("understands weekday functions of other languages", () => {
    const t = table([{ shift: "x", day: "2027-05-08" }, { shift: "y", day: "2027-05-10" }]);
    expect(after("Shifts on a weekend", build([{ op: "filter", where: "extract('wday', day) in [6, 7]" }, { op: "select", columns: ["shift"] }]), t)).toEqual(["shift", "x"]);
  });
  it("reads a bare repeat as a length of time", () => {
    const t = table([{ task: "water", day: "2027-05-04" }]);
    expect(after("One row each week starting day until 2027-05-18", build([{ op: "occurrences", start: "day", every: "week", until: "2027-05-18", into: "on" }, { op: "select", columns: ["on"] }]), t)).toEqual(["on", "2027-05-04", "2027-05-11", "2027-05-18"]);
    expect(allowedSteps("one row each week starting day, last day 2027-05-18", readIntent(""), { count: 1, text: false, lists: false })).toContain("occurrences");
  });
});

it("reads an unquoted date as a date, not a subtraction", () => {
  expect(after("Bills due before 2027-05-18", build([{ op: "filter", where: "due < 2027-05-18" }, { op: "select", columns: ["bill"] }]), bills)).toEqual(["bill", "gas", "rent"]);
});

describe("rows, groups and totals", () => {
  const visits = table([
    { guest: "Ann", on: "2027-01-01", tags: "a;b" },
    { guest: "Ann", on: "2027-03-01", tags: "b" },
    { guest: "Bo", on: "2027-02-01", tags: "" },
  ]);
  it("latest keeps the newest row, earliest the oldest", () => {
    const steps = [{ op: "sort", by: ["guest", "on desc"] }, { op: "dedupe", by: ["guest"], keep: "last" }, { op: "select", columns: ["on"] }];
    expect(after("Keep each guest's latest visit", build(steps), visits)).toEqual(["on", "2027-03-01", "2027-02-01"]);
    expect(after("Keep each guest's earliest visit", build(steps), visits)).toEqual(["on", "2027-01-01", "2027-02-01"]);
  });
  it("counts every entry of a separated list", () => {
    const want = { a: 1, b: 2 };
    const output = { name: "o.json", format: "json", shape: { map: { key: "tag", value: "n" } } };
    const count = { op: "summarize", by: ["tag"], set: { n: "count()" } };
    expect(after("Count the semicolon-separated tags", build([{ op: "derive", set: { tag: "tags" } }, count], output), visits)).toEqual(want);
    expect(after("Count the semicolon-separated tags", build([{ op: "derive", set: { tag: "split(tags, ';')" } }, count], output), visits)).toEqual(want);
    expect(after("Count each of the tags", build([{ op: "unnest", column: "tags", into: "tag" }, { op: "filter", where: "tag != ''" }, count], output), visits)).toEqual(want);
  });
  it("compares rows with the average instead of losing them", () => {
    expect(after("Bills above the average amount", build([{ op: "summarize", set: { avg: "mean(num(amount))" } }, { op: "filter", where: "num(amount) > avg" }, { op: "select", columns: ["bill"] }]), bills)).toEqual(["bill", "rent"]);
  });
  it("takes a share of the whole, with the decimals asked for", () => {
    const r = build([{ op: "summarize", by: ["paid"], set: { mine: "sum(num(amount))", all: "sum(num(amount))" } }, { op: "derive", set: { percent: "round(mine / all * 100)" } }, { op: "select", columns: ["paid", "percent"] }]);
    expect(after("What percent of amount is each paid value, one decimal", r, bills)).toEqual(["paid,percent", "no,66.7", "yes,33.3"]);
  });
  it("gives one figure per name when the name repeats", () => {
    const map = { name: "o.json", format: "json", shape: { map: { key: "paid", value: "m" } } };
    expect(after("paid to the median of amount", build([{ op: "derive", set: { m: "median(num(amount))" } }, { op: "select", columns: ["paid", "m"] }], map), bills)).toEqual({ no: 20, yes: 20 });
    expect(after("paid, and its part of the overall amount", build([{ op: "derive", set: { part: "round(num(amount) / sum(num(amount)) * 100, 1)" } }, { op: "select", columns: ["paid", "part"] }]), bills)).toEqual(["paid,part", "no,66.7", "yes,33.3"]);
    const own = build([{ op: "derive", set: { part: "round(num(amount) / sum(num(amount)) * 100, 1)" } }, { op: "select", columns: ["bill", "part"] }]);
    expect(repair("each bill's part of the overall amount", own, bills)).toEqual(own);
  });
  it("forgets a choice of columns that the total removed", () => {
    expect(after("One object with the total amount", build([{ op: "summarize", set: { total: "sum(num(amount))" } }, { op: "select", columns: ["bill", "due"] }], { name: "o.json", format: "json", shape: "row" }), bills)).toEqual({ total: 60 });
  });
  it("treats an empty cell as missing", () => {
    expect(after("Write none where tags is empty", build([{ op: "derive", set: { tags: "if(is_null(tags), 'none', tags)" } }, { op: "select", columns: ["tags"] }]), visits)).toEqual(["tags", "a;b", "b", "none"]);
  });
  it("drops a condition nobody asked for and keeps one they did", () => {
    const r = build([{ op: "filter", where: "guest == 'Ann'" }, { op: "select", columns: ["on"] }]);
    expect(after("List when the visits were", r, visits)).toHaveLength(4);
    expect(after("List when Ann came", r, visits)).toHaveLength(3);
    expect(after("List visits for the first guest", r, visits)).toHaveLength(3);
  });
});

describe("the columns and words a request spells out", () => {
  it("reads lists in several forms, only with a real column in them", () => {
    const known = ["host", "film", "fee"];
    const list = (text: string) => namedColumns(text, known)?.columns;
    expect(list("tidy.csv needs two columns: host, and label which is film.")).toEqual(["host", "label"]);
    expect(list("Save x.json with rows (how many rows), total (sum of fee) and largest (biggest fee) for y.csv.")).toEqual(["rows", "total", "largest"]);
    expect(list("Expand y.csv into plan.csv (host, date): one row a week")).toEqual(["host", "date"]);
    expect(list("Save report.csv with totals and averages.")).toBeUndefined();
    expect(list("Save x.csv with host and fee, highest first")).toEqual(["host", "fee"]);
  });
  it("gives a column the name the request uses", () => {
    expect(after("Save out.csv with bill and cost.", build([{ op: "derive", set: { the_cost: "num(amount)" } }, { op: "select", columns: ["bill", "the_cost"] }]), bills)?.[0 as never]).toBe("bill,cost");
  });
  it("builds a quoted message from its columns", () => {
    const r = call([{ op: "derive", set: { m: "concat('Bill ', bill)" } }, { op: "select", columns: ["m"] }], { text: "m" });
    expect(after("Notify me '<bill>: <amount>' for every bill", r, bills)).toEqual([{ text: "gas: 10" }, { text: "rent: 30" }, { text: "phone: 20" }]);
  });
  it("keeps the filter that decides who gets the message", () => {
    const r = call([{ op: "filter", where: "paid == 'no'" }, { op: "derive", set: { m: "concat('x ', bill)" } }, { op: "select", columns: ["m"] }], { text: "m" });
    expect(after("Notify me 'Pay <bill>' for every bill not paid", r, bills)).toEqual([{ text: "Pay gas" }, { text: "Pay rent" }]);
  });
  it("does not repeat a call or leave a total unsaid", () => {
    const r = call([{ op: "summarize", set: { total: "sum(num(amount))" } }], { text: "'Total: '" });
    expect(after("Tell me the total amount", r, bills)).toEqual([{ text: "Total: 60" }]);
    expect(repair("Tell me each bill", { ...r, steps: [], outputs: [r.outputs[0], r.outputs[0]] }, bills).outputs).toHaveLength(1);
  });
  it("reads still drafting as a status", () => {
    expect(readIntent("Which bids are still drafting?").effects).toEqual([]);
    expect(readIntent("Draft an email to each bidder").effects).toEqual(["email.draft"]);
  });
});
