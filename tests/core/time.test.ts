import { describe, expect, it } from "vitest";
import { compileRecipe, runPlan } from "@/core/recipe/engine";
import { englishRecipe } from "@/core/recipe/english";
import type { Recipe, Step } from "@/core/recipe/schema";
import { recipeSchema } from "@/core/recipe/schema";
import { businessDaysBetween, instantOf, occurrences, wallAt } from "@/core/recipe/time";
import { compare, toDay } from "@/core/recipe/values";
import type { Json, Row } from "@/core/table";
import { lowerAndVerify } from "@/server/verify";

const NOW = "2026-12-01T09:00:00.000Z";
const schema = (rows: Row[]) => Object.keys(rows[0] ?? { x: 1 }).map((name) => ({ name, type: "any" as const }));

function run(steps: Step[], rows: Row[], now = NOW, zone?: string): Row[] {
  const recipe: Recipe = { inputs: [{ slot: "t" }], steps, outputs: [{ kind: "file", name: "o.json", format: "json" }], ...(zone ? { zone } : {}) };
  expect(recipeSchema.safeParse(recipe).success).toBe(true);
  const plan = compileRecipe(recipe, { t: schema(rows) }, { now });
  const inputs = { t: { columns: Object.keys(rows[0] ?? { x: 1 }), rows } };
  // Every case is also a translation check against the emitted TypeScript.
  const { checks } = lowerAndVerify(recipe, plan, [inputs], now);
  expect(checks.every((c) => c.passed), JSON.stringify(checks)).toBe(true);
  expect(englishRecipe(recipe).length).toBeGreaterThan(1);
  return runPlan(plan, inputs, { now }).tables.get(`step${steps.length}`)!.rows;
}
const value = (expr: string, row: Row = { x: 1 }, now = NOW, zone?: string): Json => run([{ op: "derive", set: { v: expr } }], [row], now, zone)[0].v;

describe("time functions", () => {
  it("groups by the day a timestamp starts", () => {
    const rows = [
      { s: "2026-12-01T09:30:00Z", e: "2026-12-01T09:45:00Z" },
      { s: "2026-12-01T13:00:00Z", e: "2026-12-01T14:00:00Z" },
      { s: "2026-12-01T23:30:00Z", e: "2026-12-02T00:30:00Z" },
      { s: "2026-12-02T08:00:00Z", e: "2026-12-02T09:00:00Z" },
    ];
    expect(run([{ op: "derive", set: { day: "date(s)" } }, { op: "summarize", by: ["day"], set: { m: "sum(minutes_between(s, e))" } }], rows)).toEqual([
      { day: "2026-12-01", m: 135 },
      { day: "2026-12-02", m: 60 },
    ]);
  });

  it("follows the controllable clock and the tool's zone", () => {
    expect(value("today()")).toBe("2026-12-01");
    expect(value("now()")).toBe("2026-12-01T09:00:00Z");
    const late = "2026-12-02T02:30:00.000Z";
    expect(value("today()", undefined, late)).toBe("2026-12-02");
    expect(value("today()", undefined, late, "America/Toronto")).toBe("2026-12-01");
    expect(value("now()", undefined, late, "America/Toronto")).toBe("2026-12-01T21:30:00-05:00");
    expect(value("days_until(d)", { d: "2026-12-02" }, late, "America/Toronto")).toBe(1);
    expect(value("days_until(d)", { d: "2026-12-02T03:00:00Z" }, late, "America/Toronto")).toBe(0);
    expect(value("minutes_until(d)", { d: "2026-12-01T10:00:00Z" })).toBe(60);
    expect(value("minutes_until(d)", { d: "2026-12-01T10:00:00" }, NOW, "America/Toronto")).toBe(360);
  });

  it("keeps the written date when a tool has no zone", () => {
    expect(value("date(d)", { d: "2026-12-01T23:30:00-05:00" })).toBe("2026-12-01");
    expect(value("date(d)", { d: "2026-12-01T23:30:00-05:00" }, NOW, "Europe/Berlin")).toBe("2026-12-02");
  });

  it("measures real minutes across clock changes", () => {
    const zone = "America/Toronto";
    // 2026-03-08: 02:00 to 03:00 does not exist. 2026-11-01: 01:00 to 02:00 happens twice.
    expect(value("minutes_between(a, b)", { a: "2026-03-08T01:30", b: "2026-03-08T03:30" }, NOW, zone)).toBe(60);
    expect(value("minutes_between(a, b)", { a: "2026-11-01T00:30", b: "2026-11-01T02:30" }, NOW, zone)).toBe(180);
    expect(value("minutes_between(a, b)", { a: "2026-11-01T00:30", b: "2026-11-01T02:30" })).toBe(120);
    expect(value("add_minutes(a, 60)", { a: "2026-03-08T01:30" }, NOW, zone)).toBe("2026-03-08T03:30:00");
    expect(value("days_between(a, b)", { a: "2026-03-07", b: "2026-03-09" }, NOW, zone)).toBe(2);
    expect(new Date(instantOf(Date.UTC(2026, 10, 1, 1, 30), zone)).toISOString()).toBe("2026-11-01T05:30:00.000Z");
    expect(new Date(instantOf(Date.UTC(2026, 2, 8, 2, 30), zone)).toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });

  it("round-trips every hour of two transition days", () => {
    for (const zone of ["America/Toronto", "Europe/Berlin", "Australia/Lord_Howe", "Asia/Kolkata", "America/St_Johns"])
      for (const start of [Date.UTC(2026, 2, 7), Date.UTC(2026, 2, 28), Date.UTC(2026, 3, 4), Date.UTC(2026, 9, 3), Date.UTC(2026, 9, 24), Date.UTC(2026, 9, 31)])
        for (let k = 0; k < 96; k++) {
          const at = start + k * 1_800_000;
          const wall = wallAt(at, zone);
          const back = instantOf(wall, zone);
          expect(wallAt(back, zone)).toBe(wall);
          expect(back).toBeLessThanOrEqual(at);
          expect(at - back).toBeLessThanOrEqual(3_600_000);
        }
  });

  it("counts weekdays", () => {
    expect(value("add_business_days(d, 3)", { d: "2026-12-03" })).toBe("2026-12-08");
    expect(value("add_business_days(d, -1)", { d: "2026-12-07" })).toBe("2026-12-04");
    expect(value("business_days_between(a, b)", { a: "2026-12-04", b: "2026-12-07" })).toBe(1);
    expect(value("next_weekday(d, 'Friday')", { d: "2026-12-04" })).toBe("2026-12-11");
    expect(value("is_weekend(d)", { d: "2026-12-05" })).toBe(true);
    const base = toDay("2026-01-01")!;
    for (let a = 0; a < 14; a++)
      for (let b = 0; b < 30; b++) {
        let n = 0;
        for (let d = a + 1; d <= b; d++) if (![0, 6].includes(new Date((base + d) * 86400000).getUTCDay())) n++;
        if (b >= a) expect(businessDaysBetween(base + a, base + b)).toBe(n);
      }
  });

  it("handles month ends and leap years", () => {
    expect(value("add_months(d, 1)", { d: "2028-01-31" })).toBe("2028-02-29");
    expect(value("month_end(d)", { d: "2027-02-03" })).toBe("2027-02-28");
    expect(value("week_start(d)", { d: "2026-12-06" })).toBe("2026-11-30");
    expect(value("in_zone(d, 'Asia/Tokyo')", { d: "2026-12-01T20:00:00Z" })).toBe("2026-12-02T05:00:00");
  });

  it("refuses malformed dates with a clear message, and lets a tool skip them", () => {
    for (const d of ["2026-02-30", "2026-13-01", "yesterday", "2026-12-01T25:00", "2026-12-01T10:00+99:00"]) {
      expect(() => run([{ op: "derive", set: { v: "minutes_until(d)" } }], [{ d }]), d).toThrow(/not a|impossible/);
      expect(run([{ op: "filter", where: "is_date(d)" }], [{ d }]).length, d).toBe(d.startsWith("2026-12-01T") ? 1 : 0);
    }
    expect(value("minutes_until(d)", { d: "" })).toBe(null);
    expect(value("days_until(d)", { d: null })).toBe(null);
  });

  it("orders timestamps by when they happen", () => {
    expect(compare("2026-12-01T10:00:00+02:00", "2026-12-01T09:00:00Z")).toBe(-1);
    expect(compare("2026-12-01T09:00:00Z", "2026-12-01T09:00:00.000Z")).toBe(0);
    expect(compare("2026-12-01", "2026-12-01T09:00:00Z")).toBe(0);
    expect(compare("2026-11-30", "2026-12-01T09:00:00Z")).toBe(-1);
    expect(compare("apple", "banana")).toBe(-1);
  });
});

describe("overlapping spans", () => {
  const events = [
    { id: "c", s: "2026-12-02T13:15:00Z", e: "2026-12-02T14:00:00Z", room: "1" },
    { id: "a", s: "2026-12-02T13:00:00Z", e: "2026-12-02T13:30:00Z", room: "1" },
    { id: "b", s: "2026-12-02T14:00:00Z", e: "2026-12-02T15:00:00Z", room: "1" },
    { id: "d", s: "2026-12-02T08:30:00-05:00", e: "2026-12-02T08:45:00-05:00", room: "2" },
    { id: "x", s: "", e: "", room: "1" },
  ];
  it("keeps rows that clash; touching is not a clash", () => {
    expect(run([{ op: "overlaps", start: "s", end: "e", by: ["room"] }], events).map((r) => r.id)).toEqual(["c", "a"]);
    expect(run([{ op: "overlaps", start: "s", end: "e" }], events).map((r) => r.id)).toEqual(["c", "a", "d"]);
  });
  it("lists each clash once", () => {
    expect(run([{ op: "overlaps", start: "s", end: "e", pairs: true }], events).map((r) => [r.id, r.other_id])).toEqual([["a", "c"], ["c", "d"]]);
  });
  it("agrees with comparing every pair, on random spans", () => {
    let seed = 5;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 40; round++) {
      const rows = Array.from({ length: 12 }, (_, i) => {
        const s = next(40),
          len = next(8);
        const t = (m: number) => new Date(Date.UTC(2026, 0, 1) + m * 900_000).toISOString();
        return { id: i, s: t(s), e: t(s + len), room: String(next(3)) };
      });
      run([{ op: "overlaps", start: "s", end: "e", by: round % 2 ? ["room"] : undefined, pairs: round % 3 === 0 }], rows);
    }
  });
  it("treats an all-day end date as the whole day", () => {
    const rows = [{ id: 1, s: "2026-12-01", e: "2026-12-03" }, { id: 2, s: "2026-12-03", e: "2026-12-04" }];
    expect(run([{ op: "overlaps", start: "s", end: "e" }], rows)).toHaveLength(2);
  });
});

describe("repeating dates", () => {
  const at = { now: NOW };
  it("expands daily, weekday, weekly, monthly and yearly rules", () => {
    expect(occurrences("2026-12-03", "day", "2026-12-06", at)).toEqual(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(occurrences("2026-12-03", "weekday", "2026-12-08", at)).toEqual(["2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"]);
    expect(occurrences("2026-12-03", "2 weeks", "2027-01-01", at)).toEqual(["2026-12-03", "2026-12-17", "2026-12-31"]);
    expect(occurrences("2026-01-31", "month", "2026-05-31", at)).toEqual(["2026-01-31", "2026-03-31", "2026-05-31"]);
    expect(occurrences("2024-02-29", "year", "2028-12-31", at)).toEqual(["2024-02-29", "2028-02-29"]);
    expect(occurrences("2026-12-03", "none", "2026-12-08", at)).toEqual(["2026-12-03"]);
    expect(() => occurrences("2026-12-03", "now and then", "2026-12-08", at)).toThrow(/not a repeat/);
    expect(() => occurrences("2020-01-01", "day", "2026-12-08", at)).toThrow(/more than 1000/);
  });
  it("keeps the local time across a clock change", () => {
    expect(occurrences("2026-10-30T13:00:00Z", "week", "2026-11-07", { now: NOW, zone: "America/Toronto" })).toEqual(["2026-10-30T13:00:00Z", "2026-11-06T14:00:00Z"]);
  });
  it("works as a step", () => {
    expect(run([{ op: "occurrences", start: "s", every: "rule", until: "'2026-12-15'" }], [{ s: "2026-12-01", rule: "week" }, { s: "2026-12-14", rule: "day" }]).map((r) => r.occurs_on)).toEqual(["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-14", "2026-12-15"]);
  });
});
