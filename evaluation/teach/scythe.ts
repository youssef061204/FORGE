/**
 * Runs Teach by example on the Scythe benchmark (Wang, Cheung and Bodik, PLDI
 * 2017): tables and wanted results from Stack Overflow questions. The data has
 * no licence, so it isn't copied here.
 *
 *   git clone https://github.com/Mestway/Scythe
 *   npx tsx evaluation/teach/scythe.ts --dir=Scythe/data/dev_set [--only=001,002] [--show]
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { learn } from "../../src/core/teach/learn";
import type { Table } from "../../src/core/table";
import { encodeTable } from "../../src/core/codec";

const args = new Map(process.argv.slice(2).map((a) => a.split(/=(.*)/s).slice(0, 2) as [string, string]));

export function readCase(text: string): { inputs: Table[]; output: Table } {
  const sections: { kind: string; lines: string[] }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const head = /^\s*#\s*(input|output|constraint|solution)\b/i.exec(raw);
    if (head) sections.push({ kind: head[1].toLowerCase(), lines: [] });
    else if (sections.length && raw.trim() && !raw.trim().startsWith("//")) sections.at(-1)!.lines.push(raw.trim());
  }
  const table = (lines: string[]): Table => {
    const rows = lines.filter((l) => !/^[|\s+=-]*$/.test(l)).map((l) => (l.includes("|") ? l.replace(/^\||\|$/g, "").split("|") : l.split(",")).map((c) => c.trim()));
    const used = new Map<string, number>();
    const columns = rows[0].map((c) => {
      const k = used.get(c) ?? 0;
      used.set(c, k + 1);
      return k ? `${c}_${k + 1}` : c || "column";
    });
    return { columns, rows: rows.slice(1).map((r) => Object.fromEntries(columns.map((c, i) => [c, /^null$/i.test(r[i] ?? "") ? "" : (r[i] ?? "")]))) };
  };
  return { inputs: sections.filter((s) => s.kind === "input").map((s) => table(s.lines)), output: table(sections.find((s) => s.kind === "output")!.lines) };
}

if (process.argv[1]?.includes("scythe")) {
  const dir = args.get("--dir")!;
  const only = args.get("--only")?.split(",");
  const files = readdirSync(dir).filter((f) => statSync(join(dir, f)).isFile() && (!only || only.some((o) => f.startsWith(o))));
  const results: { id: string; solved: boolean; ms: number; anyOrder?: boolean; recipe?: unknown; note?: string }[] = [];
  for (const f of files) {
    let c;
    try {
      c = readCase(readFileSync(join(dir, f), "utf8"));
    } catch (e) {
      results.push({ id: f, solved: false, ms: 0, note: `unreadable: ${(e as Error).message}` });
      continue;
    }
    const t0 = Date.now();
    const r = learn(c.inputs.map((table, i) => ({ slot: `table${i + 1}`, format: "csv" as const, table })), { name: "result.csv", format: "csv", text: encodeTable(c.output, "csv") }, { budgetMs: Number(args.get("--budget") ?? 10000) });
    const best = r.lessons[0];
    results.push({ id: f, solved: !!best, ms: Date.now() - t0, anyOrder: best?.anyOrder, recipe: best?.recipe.steps });
    console.log(f.padEnd(8), best ? "solved" : "MISSED", `${Date.now() - t0}ms`, args.has("--show") && best ? `${best.cost.toFixed(1)} ${best.anyOrder ? "(any order) " : ""}${JSON.stringify(best.recipe.steps)}` : "");
  }
  const solved = results.filter((r) => r.solved).length;
  console.log(`${solved} of ${results.length} solved`);
  if (args.get("--out")) writeFileSync(args.get("--out")!, JSON.stringify({ dir: dir.split(/[\\/]/).slice(-2).join("/"), solved, n: results.length, results }, null, 1) + "\n");
}
