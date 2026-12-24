/**
 * Does an installed tool already do this? Only when the request says nothing
 * the tool's own name, description, request and columns don't already say: one
 * unexplained word ("average", "shorter", "per day") means new work.
 */
import type { Recipe } from "../recipe/schema";

const SYNONYMS: [string, string[]][] = [
  ["sum", ["total", "tally", "add", "adds", "adding", "sums", "totals", "altogether"]],
  ["spend", ["spent", "spending", "spendings", "expense", "expenses", "costs", "cost"]],
  ["group", ["per", "by", "each", "every"]],
  ["least", ["more", "over", "above", "taller", "older", "higher", "greater", "larger", "minimum"]],
  ["pass", ["passed", "passing", "passes"]],
  ["save", ["write", "saves", "make", "creates", "output"]],
];
const CANON = new Map(SYNONYMS.flatMap(([k, vs]) => vs.map((v) => [v, k] as const)));
const FILLER = new Set(
  "the a an and or of to in on for with as from is are be it its this that these those my our i we you your me please again use run using do does did done thing things same usual just now have has had up out into through file files data tool one go can could would like then all any one's what's who's them they where when how much many was were will time once keep keeps find list show which who what get give filter select pick want need".split(" "),
);

export function stem(word: string): string {
  const w = CANON.get(word) ?? word;
  if (CANON.has(word)) return w;
  const s = w.replace(/ies$/, "y").replace(/(sses|shes|ches|xes)$/, (m) => m.slice(0, -2)).replace(/([^s])s$/, "$1");
  return CANON.get(s) ?? (s.length > 5 ? s.replace(/(ing|ed)$/, "") : s);
}

export function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-zÀ-￿][a-z0-9À-￿']*|\d+(?:\.\d+)?/g) ?? []).filter((w) => !FILLER.has(w)).map(stem);
}

export type ReusableTool = { toolId: string; name: string; description: string; request?: string; recipe: Recipe };

function expressions(recipe: Recipe): string {
  return JSON.stringify(recipe.steps).replace(/[^A-Za-z0-9_.]+/g, " ").replace(/_/g, " ");
}

export function findReusable(request: string, tools: ReusableTool[], fileNames: string[]): ReusableTool | undefined {
  const asks = [...new Set(contentWords(request.replace(/[\w-]+\.(?:csv|tsv|json|txt|md|log)\b/gi, " ")))];
  if (!asks.length) return undefined;
  const named = [...request.matchAll(/\b[\w][\w-]*\.(?:csv|tsv|json|txt|md|log)\b/gi)].map((m) => m[0].toLowerCase());
  const inputs = fileNames.map((f) => f.toLowerCase());
  const scored = tools.flatMap((tool) => {
    const outputs = tool.recipe.outputs.flatMap((o) => (o.kind === "file" ? [o.name.toLowerCase()] : []));
    // A file the tool doesn't write is a different job.
    if (named.some((n) => !outputs.includes(n) && !inputs.includes(n))) return [];
    const files = [...inputs, ...outputs].join(" ").replace(/[^a-z0-9]+/g, " ");
    const knows = new Set(contentWords(`${tool.name} ${tool.description} ${tool.request ?? ""} ${expressions(tool.recipe)} ${files}`));
    const name = contentWords(tool.name);
    const unknown = asks.filter((w) => !knows.has(w));
    const shared = asks.length - unknown.length;
    const wholeName = name.every((w) => asks.includes(w));
    // Naming the tool allows one word it doesn't know; otherwise all must fit.
    if (!(unknown.length === 0 && (shared >= 2 || wholeName)) && !(wholeName && unknown.length <= 1 && !/\d/.test(unknown.join("")))) return [];
    return [{ tool, score: shared + (wholeName ? 2 : 0) }];
  });
  scored.sort((a, b) => b.score - a.score);
  if (scored.length > 1 && scored[0].score === scored[1].score) return undefined;
  return scored[0]?.tool;
}
