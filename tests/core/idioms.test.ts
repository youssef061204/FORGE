import { describe, expect, it } from "vitest";
import { profileTable, schemaOf } from "../../src/core/profile";
import { compileRecipe, runPlan } from "../../src/core/recipe/engine";
import { recipeSchema, type Recipe } from "../../src/core/recipe/schema";
import { repairIdioms } from "../../src/core/synth/idioms";
import { decideRoute } from "../../src/core/synth/route";
import { parseSchedule } from "../../src/core/synth/schedule";
import { readIntent } from "../../src/core/synth/intent";
import { repairByWording } from "../../src/core/synth/wording";
import { findCounterexamples } from "../../src/core/verify/counterexamples";
import type { Row, Table } from "../../src/core/table";

const NOW = "2027-05-04T09:00:00Z";
const table = (rows: Row[]): Table => ({ columns: Object.keys(rows[0]), rows });
const build = (steps: unknown[], output: Record<string, unknown> = {}, slots = ["t"]) =>
  recipeSchema.parse({ inputs: slots.map((slot) => ({ slot, format: "csv" })), steps, outputs: [{ kind: "file", name: "out.csv", format: "csv", ...output }] }) as Recipe;
const json = (shape?: unknown) => ({ name: "out.json", format: "json", ...(shape ? { shape } : {}) });
const compile = (r: Recipe, tables: Record<string, Table>) => compileRecipe(r, Object.fromEntries(Object.entries(tables).map(([k, t]) => [k, schemaOf(profileTable(t))])), { now: NOW });
function after(request: string, r: Recipe, tables: Record<string, Table>, wording = false) {
  let next = repairIdioms(r, { request, tables }).recipe;
  if (wording) next = repairByWording(next, { request, intent: readIntent(request), tables, now: NOW }).recipe;
  const o = runPlan(compile(next, tables), tables, { now: NOW }).outputs[0];
  return o.kind === "file" ? (o.format === "json" ? o.value : o.text.trim().split("\n")) : undefined;
}

const jobs = table([
  { id: "2", owner: "li@a.test", kind: "saw", begun: "2027-05-03T08:00", ended: "2027-05-03T10:30", units: "4", need: "10" },
  { id: "10", owner: "bo@b.test", kind: "drill", begun: "2027-05-04T08:00", ended: "2027-05-04T09:00", units: "7", need: "9" },
  { id: "1", owner: "li@a.test", kind: "drill", begun: "2027-05-12T07:00", ended: "2027-05-12T07:15", units: "1", need: "2" },
]);

describe("functions of other languages", () => {
  it("reads date_trunc, add_hours and an index after split", () => {
    const r = build([{ op: "derive", set: { week: "date_trunc('week', begun)", later: "add_hours(begun, units)", site: "split(owner,'@')[1]" } }, { op: "select", columns: ["week", "later", "site"] }]);
    expect(after("", r, { t: jobs })).toEqual(["week,later,site", "2027-05-03,2027-05-03T12:00:00,a.test", "2027-05-03,2027-05-04T15:00:00,b.test", "2027-05-10,2027-05-12T08:00:00,a.test"]);
  });
  it("does not lose hours in days times 24", () => {
    expect(after("", build([{ op: "derive", set: { h: "days_between(begun, ended) * 24" } }, { op: "select", columns: ["h"] }]), { t: jobs })).toEqual(["h", "2.5", "1", "0.25"]);
  });
  it("numbers rows in the order of the sort before", () => {
    const steps = [{ op: "sort", by: ["num(units) desc"] }, { op: "derive", set: { place: "row_number()" } }, { op: "select", columns: ["place", "id"] }];
    expect(after("", build(steps), { t: jobs })).toEqual(["place,id", "1,10", "2,2", "3,1"]);
    expect(() => compile(build([{ op: "filter", where: "row_number() == 1" }]), { t: jobs })).toThrow(/derive/);
  });
  it("puts groups of a pattern into its replacement", () => {
    const r = build([{ op: "derive", set: { at: "regex_replace(owner, '(\\\\w+)@(\\\\w+).*', '\\\\2-$1')" } }, { op: "select", columns: ["at"] }]);
    expect(after("", r, { t: jobs })).toEqual(["at", "a-li", "b-bo", "a-li"]);
  });
});

describe("calculations where a column name belongs", () => {
  it("works out 'need - units as short'", () => {
    expect(after("", build([], { columns: ["id", "need - units as short"] }), { t: jobs })).toEqual(["id,short", "2,6", "10,2", "1,1"]);
  });
  it("groups by an expression under the name the request uses", () => {
    const r = build([{ op: "summarize", by: ["date_trunc('week', begun)"], set: { jobs: "count()" } }, { op: "select", columns: ["week", "jobs"] }]);
    expect(after("jobs per week", r, { t: jobs })).toEqual(["week,jobs", "2027-05-03,2", "2027-05-10,1"]);
  });
  it("names the one part of a pattern after the missing column", () => {
    expect(after("", build([{ op: "match", column: "owner", pattern: "@(\\w)" }], { columns: ["id", "letter"] }), { t: jobs })).toEqual(["id,letter", "2,a", "10,b", "1,a"]);
  });
});

describe("tables and groups", () => {
  const people = table([{ mail: "li@a.test", name: "Li" }, { mail: "zoe@c.test", name: "Zoe" }]);
  it("joins on the column that holds the same values", () => {
    const r = build([{ op: "join", with: "t", on: ["mail"], kind: "anti" }, { op: "select", columns: ["name"] }], {}, ["people", "t"]);
    expect(after("", r, { people, t: jobs })).toEqual(["name", "Zoe"]);
  });
  it("reads 'in (select ...)' as a join", () => {
    const r = build([{ op: "filter", where: "units > 1 and owner in (select mail from people)" }, { op: "select", columns: ["id", "name"] }], {}, ["t", "people"]);
    expect(after("", r, { t: jobs, people })).toEqual(["id,name", "2,Li"]);
  });
  it("gives each named column its own rows", () => {
    const r = build([{ op: "summarize", by: ["owner"], set: { saw: "sum(num(units))", drill: "sum(num(units))" } }]);
    expect(after("", r, { t: jobs })).toEqual(["owner,saw,drill", "li@a.test,4,1", "bo@b.test,0,7"]);
  });
});

describe("what the words ask for", () => {
  it("one written object is the first row, not a map", () => {
    const r = build([{ op: "summarize", by: ["kind"], set: { count: "count()" } }, { op: "sort", by: ["count desc"] }], json({ map: { key: "kind", value: "count" } }));
    expect(after('Which kind has the most jobs? Save out.json as {"kind": text, "jobs": n}.', r, { t: jobs }, true)).toEqual({ kind: "drill", jobs: 2 });
  });
  it("a time in the past cannot be more than a day ahead", () => {
    const seen = table([{ who: "a", seen: "2027-05-01" }, { who: "b", seen: "2027-05-04" }]);
    expect(after("Who has been away for more than 1 day?", build([{ op: "filter", where: "days_between(now(), seen) > 1" }, { op: "select", columns: ["who"] }]), { t: seen }, true)).toEqual(["who", "a"]);
  });
  it("keeps the exact average unless rounding is asked for", () => {
    const r = build([{ op: "summarize", set: { m: "round(mean(num(need)))" } }]);
    expect(after("the average need of drills and saws", build([{ op: "filter", where: "need != '2'" }, ...r.steps]), { t: jobs }, true)).toEqual(["m", "9.5"]);
    expect(after("the average need, rounded to a whole number", build([{ op: "filter", where: "need != '2'" }, ...r.steps]), { t: jobs }, true)).toEqual(["m", "10"]);
  });
  it("a quoted beginning is not the whole text", () => {
    const r = recipeSchema.parse({ inputs: [{ slot: "t", format: "csv" }], steps: [], outputs: [{ kind: "action", op: "mail.draft", args: { to: "owner", subject: "concat('Job: ', kind)" } }] }) as Recipe;
    const request = "Draft a mail to each owner with subject 'Job: ' plus the kind.";
    expect(repairByWording(r, { request, intent: readIntent(request), tables: { t: jobs }, now: NOW }).recipe.outputs).toEqual(r.outputs);
  });
  it("survives a function that was given nothing", () => {
    const r = build([{ op: "filter", where: "contains() and is_null()" }]);
    expect(() => repairByWording(r, { request: "jobs tomorrow", intent: readIntent("jobs tomorrow"), tables: { t: jobs }, now: NOW })).not.toThrow();
  });
});

describe("the clock, schedules and routing", () => {
  const clock = (request: string, steps: unknown[]) => {
    const recipe = build(steps);
    return findCounterexamples({ request, intent: readIntent(request), recipe, plan: compile(recipe, { t: jobs }), inputs: { t: jobs }, now: NOW }).filter((r) => r.name === "Follows the clock" && !r.passed).length;
  };
  it("rejects 'today' without a look at the date", () => {
    expect(clock("today's jobs", [{ op: "sort", by: ["begun"] }])).toBe(1);
    expect(clock("today's jobs", [{ op: "filter", where: "date(begun) == today()" }])).toBe(0);
  });
  it("accepts a date the request writes in words", () => {
    expect(clock("jobs next week, from 10 May 2027", [{ op: "filter", where: "date(begun) >= '2027-05-10'" }])).toBe(0);
    expect(clock("jobs next week", [{ op: "filter", where: "date(begun) >= '2027-05-10'" }])).toBe(1);
  });
  it("reads schedules written in words", () => {
    expect(parseSchedule("Check every half hour")?.everyMinutes).toBe(30);
    expect(parseSchedule("Look every two hours")?.everyMinutes).toBe(120);
    expect(parseSchedule("Every weekday, tell me")).toEqual({ everyMinutes: 1440, text: "every day, weekends included" });
  });
  it("does not take a column called email for an instruction", () => {
    expect(readIntent("Save a file with name, email and city.").effects).toEqual([]);
    expect(readIntent("Total the sales, email the result to ana@a.test.").effects).toContain("email.send");
  });
  it("knows how old 'older than a week' is", () => {
    const base = { modelNeeds: [], feasible: true, missing: "", files: 1 };
    expect(decideRoute({ ...base, request: "List orders older than a week" }).route).toBe("SYNTHESIZE");
    expect(decideRoute({ ...base, request: "List the older orders" }).route).toBe("CLARIFY");
  });
});

describe("everyday requests the samples got wrong", () => {
  const mail = table([{ id: "1", subject: "URGENT: pump", state: "open", day: "2027-05-20" }, { id: "2", subject: "Urgent tap", state: "waiting", day: "2027-05-01" }, { id: "3", subject: "urgent valve", state: "open", day: "2027-05-02" }, { id: "4", subject: "Lunch", state: "done", day: "2027-05-01" }]);
  const ids = (where: string, request: string) => after(request, build([{ op: "filter", where }, { op: "select", columns: ["id"] }]), { t: mail });
  it("searches without regard to case, unless the request quotes the text", () => {
    expect(ids("contains(subject, 'urgent')", "emails with urgent in the subject")).toEqual(["id", "1", "2", "3"]);
    expect(ids("contains(subject, 'urgent')", "emails with 'urgent' in the subject")).toEqual(["id", "3"]);
  });
  it("applies a later condition to both choices", () => {
    const where = "state == 'open' or state == 'waiting' and day <= '2027-05-03'";
    expect(ids(where, "open or waiting jobs up to 3 May")).toEqual(["id", "2", "3"]);
    expect(ids(where, "all open jobs, and waiting ones up to 3 May")).toEqual(["id", "1", "2", "3"]);
  });
  const log = table([{ line: "08:01 WARN /cart cache miss" }, { line: "08:02 ERROR /health timed out" }, { line: "08:03 INFO GET /cart 200" }]);
  it("keeps a path to one word and names the only unnamed part", () => {
    expect(after("", build([{ op: "match", column: "line", pattern: "ERROR (?<path>.+) (?<message>.+)$" }, { op: "select", columns: ["path", "message"] }]), { t: log })).toEqual(["path,message", "/health,timed out"]);
    expect(after("", build([{ op: "match", column: "line", pattern: "(WARN|ERROR) (?<path>.*)" }, { op: "select", columns: ["path", "level"] }]), { t: log })).toEqual(["path,level", "/cart,WARN", "/health,ERROR"]);
  });
  it("leaves the pattern alone when one word would lose a line", () => {
    const r = build([{ op: "match", column: "line", pattern: "INFO (?<path>.*) 200$" }, { op: "select", columns: ["path"] }]);
    expect(after("", r, { t: log })).toEqual(["path", "GET /cart"]);
  });
  it("reads a one-word pattern as a search", () => {
    for (const pattern of ["urgent", ".*urgent.*"]) expect(after("emails with urgent in the subject", build([{ op: "match", column: "subject", pattern }, { op: "select", columns: ["id"] }]), { t: mail })).toEqual(["id", "1", "2", "3"]);
  });
  it("keeps one row per person and the order the request names", () => {
    const people = table([{ name: "Bo", email: "bo@a.test", age_group: "35-44" }, { name: "BO", email: " BO@A.TEST ", age_group: "35-44" }, { name: "Li", email: "li@a.test", age_group: "18-24" }]);
    expect(after("name and email, one row per person", build([{ op: "select", columns: ["name", "email"] }]), { t: people }, true)).toEqual(["name,email", "Bo,bo@a.test", "Li,li@a.test"]);
    expect(after("how many per group, in age group order", build([{ op: "summarize", by: ["age_group"], set: { n: "count()" } }]), { t: people }, true)).toEqual(["age_group,n", "18-24,1", "35-44,2"]);
    expect(after("how many per group, in age group order", build([{ op: "summarize", set: { n: "count()" } }], { columns: ["age_group", "n"] }), { t: people }, true)).toEqual(["age_group,n", "18-24,1", "35-44,2"]);
  });
});
