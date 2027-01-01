/** Teach by example: from last month's files and the finished report to a tool that makes the next one. */
import { profileTable, schemaOf } from "../profile";
import { englishRecipe } from "../recipe/english";
import { compileRecipe, runPlan } from "../recipe/engine";
import type { Recipe } from "../recipe/schema";
import type { Table } from "../table";
import { factsOf, type Facts } from "./guard";
import { readReport } from "./learn";
import { DOUBT, GUESS, perColumn } from "./mistakes";
import type { Session } from "./session";

export type Named = { slot: string; table: Table };
export type Made = { name: string; format: string; text: string; table: Table };
/** How much to trust a rule: plain, unusual enough to check, or a guess. */
export type Trust = "sure" | "check" | "guess";
export type Learned = { recipe: Recipe; steps: string[]; trust: Trust; facts: Facts; /** other rules that still fit everything said so far */ others: number };

export function makeReport(recipe: Recipe, inputs: Named[], now?: string): Made {
  const plan = compileRecipe(recipe, Object.fromEntries(inputs.map((i) => [i.slot, schemaOf(profileTable(i.table))])), { now });
  const out = runPlan(plan, Object.fromEntries(inputs.map((i) => [i.slot, i.table])), { now }).outputs[0];
  if (out.kind !== "file") throw new Error("This rule doesn't make a file.");
  return { name: out.name, format: out.format, text: out.text, table: { columns: out.table.columns, rows: out.table.rows } };
}

export function learned(s: Session): Learned | undefined {
  const [best, ...rest] = s.lessons;
  if (!best) return undefined;
  const cost = perColumn(best, readReport(s.report).table.columns.length);
  return {
    recipe: best.recipe,
    steps: englishRecipe(best.recipe, (slot) => s.inputs.find((i) => i.slot === slot)?.table.columns ?? []).filter((l) => l.kind === "step").map((l) => l.text),
    trust: cost > GUESS ? "guess" : cost > DOUBT ? "check" : "sure",
    facts: factsOf(best.recipe, s.inputs),
    others: rest.filter((l) => l.cost < best.cost + 3).length,
  };
}
