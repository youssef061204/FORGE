/** Runs a taught rule on files. Kept apart from the search, so a downloaded tool stays small. */
import { profileTable, schemaOf } from "../profile";
import { compileRecipe, runPlan } from "../recipe/engine";
import type { Recipe } from "../recipe/schema";
import type { Table } from "../table";

export type Named = { slot: string; table: Table };
export type Made = { name: string; format: string; text: string; table: Table };

export function makeReport(recipe: Recipe, inputs: Named[], now?: string): Made {
  const plan = compileRecipe(recipe, Object.fromEntries(inputs.map((i) => [i.slot, schemaOf(profileTable(i.table))])), { now });
  const out = runPlan(plan, Object.fromEntries(inputs.map((i) => [i.slot, i.table])), { now }).outputs[0];
  if (out.kind !== "file") throw new Error("This rule doesn't make a file.");
  return { name: out.name, format: out.format, text: out.text, table: { columns: out.table.columns, rows: out.table.rows } };
}

