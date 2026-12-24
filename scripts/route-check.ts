/** Routes every task of a set by rule alone (no model) and lists disagreements. npx tsx scripts/route-check.ts dev2 test2 */
import { readFileSync } from "node:fs";
import { decode, type Format } from "../src/core/codec";
import type { CapabilityId } from "../src/core/contracts/capabilities";
import { changesTool, decideRoute, findExtendTarget, requestKey } from "../src/core/synth/route";
import { findReusable } from "../src/core/synth/reuse";
import type { Mission } from "../evaluation/test2-runner";

for (const set of process.argv.slice(2)) {
  const { cases } = JSON.parse(readFileSync(`evaluation/${set}/missions.json`, "utf8")) as { cases: Mission[] };
  let right = 0;
  for (const m of cases) {
    const enabled: Partial<Record<CapabilityId, boolean>> = {};
    for (const c of m.connectors) if (c.status === "connected") for (const k of c.capabilities) enabled[k as CapabilityId] = true;
    const vocabulary = new Set<string>();
    const reads = m.connectors.filter((c) => c.status === "connected").flatMap((c) => c.operations.filter((o) => o.kind === "read"));
    const rows = [...m.files.map((f) => decode(f.text, f.format as Format).table), ...m.connectors.flatMap((c) => Object.values(c.collections).map((r) => ({ columns: Object.keys(r[0] ?? {}), rows: r })))];
    for (const t of rows) {
      for (const c of t.columns) for (const w of c.toLowerCase().split(/[^a-z]+/)) vocabulary.add(w);
      for (const r of t.rows) for (const v of Object.values(r)) if (typeof v === "string" && v.length <= 24) vocabulary.add(v.toLowerCase());
    }
    const tools = m.installed.map((t) => ({ toolId: t.name, name: t.name, description: t.description, request: requestKey(t.request), recipe: t.recipe }));
    const reuse = tools.find((t) => t.request === requestKey(m.request)) ?? (changesTool(m.request) ? undefined : findReusable(m.request, tools, m.files.map((f) => f.name)));
    const d = decideRoute({ request: m.request, modelNeeds: [], feasible: true, missing: "", files: m.files.length + reads.length, enabled, reuse, extend: findExtendTarget(m.request, tools), vocabulary });
    if (d.route === m.expect.route) right++;
    else console.log(set, m.id, `${d.route} instead of ${m.expect.route}`, "|", m.request.slice(0, 110), "|", (d.missing ?? []).join(",") || d.reason.slice(0, 60));
  }
  console.log(`${set}: ${right} of ${cases.length} routed as expected`);
}
