/** Teach by example: from last month's files and the finished report to a tool that makes the next one. */
import { englishRecipe } from "../recipe/english";
import type { Recipe } from "../recipe/schema";
import { factsOf, type Facts } from "./guard";
import { readReport } from "./learn";
import { perColumn } from "./mistakes";
import { inferred, trustIn, unused, type Trust } from "./trust";
import type { Session } from "./session";

export { makeReport, type Made, type Named } from "./make";
export type { Trust } from "./trust";
export type Learned = { recipe: Recipe; steps: string[]; trust: Trust; /** figures the rule relies on that nobody mentioned */ inferred: { value: string; where: string }[]; /** numbers in the sentence that the rule never uses */ unused: number[]; facts: Facts; /** other rules that still fit everything said so far */ others: number };

export function learned(s: Session): Learned | undefined {
  const [best, ...rest] = s.lessons;
  if (!best) return undefined;
  const cost = perColumn(best, readReport(s.report).table.columns.length);
  return {
    recipe: best.recipe,
    steps: englishRecipe(best.recipe, (slot) => s.inputs.find((i) => i.slot === slot)?.table.columns ?? []).filter((l) => l.kind === "step").map((l) => l.text),
    trust: trustIn(best.recipe, cost, s.hint ?? ""),
    inferred: inferred(best.recipe, s.hint ?? ""),
    unused: unused(best.recipe, s.hint ?? ""),
    facts: factsOf(best.recipe, s.inputs),
    others: rest.filter((l) => l.cost < best.cost + 3).length,
  };
}
