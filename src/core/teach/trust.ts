/**
 * What in a rule came from nowhere but the report itself. A limit of 12.25
 * that nobody mentioned may fit every line by luck, so a person should see it
 * and say yes before the rule is called sure.
 */
import { parseExpr, printExpr, walkExpr, type Expr } from "../recipe/expr";
import type { Recipe } from "../recipe/schema";
import { hintFrom, unitsIn, type Hint } from "./hint";
import { DOUBT, GUESS } from "./mistakes";

/** How much to trust a rule: plain, unusual enough to check, or a guess. */
export type Trust = "sure" | "check" | "guess";

/** Arguments that say how to write a value, not what it is. */
const WRITING = new Set(["round", "fixed", "left", "right", "slice", "split_part", "format_date", "parse_date", "regex_replace", "concat", "join", "split", "extract", "matches", "minutes_between", "hours_between", "in_zone", "coalesce", "replace"]);
/** Minutes in an hour, days in a year, cents in a pound. */
const UNITS = new Set([0, 1, 60, 3600, 1440, 24, 7, 365, 365.25, 12, 52, 100, 1000]);

const said = (n: number, hint: Hint) => {
  const a = Math.abs(n);
  const near = (x: number) => Math.abs(x - a) < 1e-9 * Math.max(1, a);
  return [...hint.numbers].some((h) => near(h) || near(h / 100) || near(1 + h / 100) || near(1 - h / 100) || unitsIn(hint.text).some((u) => near(h * u)) || (Number.isInteger(h) && Number.isInteger(a) && (near(h - 1) || near(h + 1))));
};

/** The numbers, dates and lists a rule relies on that the sentence never gave, each with the piece of the rule it stands in. */
export function inferred(recipe: Recipe, sentence: string): { value: string; where: string }[] {
  const hint = hintFrom(sentence);
  const out = new Map<string, { value: string; where: string }>();
  const note = (value: string, where: Expr) => out.has(value) || out.set(value, { value, where: printExpr(where) });
  const look = (e: Expr, parent: Expr | undefined, over: Expr) => {
    if (e.k === "lit") {
      if (typeof e.v === "number") {
        const scale = parent?.k === "bin" && (parent.op === "*" || parent.op === "/" || parent.op === "%");
        if ((UNITS.has(Math.abs(e.v)) && (scale || e.v === 0 || Math.abs(e.v) === 1)) || said(e.v, hint)) return;
        note(String(e.v), over);
      } else if (typeof e.v === "string" && /^\d{4}-\d\d(-\d\d)?$/.test(e.v) && !sentence.includes(e.v)) note(e.v, over);
      return;
    }
    if (e.k === "list") {
      const texts = e.items.filter((x) => x.k === "lit" && typeof x.v === "string" && !sentence.toLowerCase().includes(x.v.toLowerCase()));
      if (texts.length > 2) return void note(`a list of ${e.items.length}`, over);
      e.items.forEach((x) => look(x, e, over));
    } else if (e.k === "call") {
      if (e.fn === "if") {
        // if(x == 'a', 1, if(x == 'b', 2, …)): one case after another, straight out of the report.
        let cases = 0;
        for (let at: Expr = e; at.k === "call" && at.fn === "if"; at = at.args[2]) if (at.args[0].k === "bin" && at.args[0].op === "==" && at.args[0].r.k === "lit" && typeof at.args[0].r.v === "string" && !sentence.toLowerCase().includes(at.args[0].r.v.toLowerCase())) cases++;
        if (cases > 2) return void note(`${cases} separate cases`, over);
      }
      e.args.forEach((a, i) => (i && a.k === "lit" && WRITING.has(e.fn) ? undefined : look(a, e, e.fn === "if" && i === 0 ? a : over)));
    } else if (e.k === "bin") {
      const test = /^(==|!=|<|<=|>|>=|in|not in)$/.test(e.op);
      look(e.l, e, test ? e : over);
      look(e.r, e, test ? e : over);
    } else if (e.k === "neg" || e.k === "not") look(e.arg, parent, over);
  };
  for (const s of recipe.steps) {
    const exprs = s.op === "filter" ? [s.where] : s.op === "derive" || s.op === "summarize" ? Object.values(s.set) : [];
    for (const src of exprs) {
      let e: Expr;
      try {
        e = parseExpr(src);
      } catch {
        continue;
      }
      // Times written as text, 07:05, are not figures.
      let calls = 0;
      walkExpr(e, () => calls++);
      if (calls) look(e, undefined, e);
    }
    if (s.op === "limit" && !said(s.n, hint)) out.set(`the first ${s.n}`, { value: `the first ${s.n}`, where: "" });
  }
  return [...out.values()];
}

/** Numbers the sentence gives that the rule never uses: a minimum charge no line happened to reach. */
export function unused(recipe: Recipe, sentence: string): number[] {
  const hint = hintFrom(sentence);
  const used: number[] = [];
  const text: string[] = [];
  for (const s of recipe.steps) {
    if (s.op === "limit" || s.op === "dedupe") used.push("n" in s && typeof s.n === "number" ? s.n : 1);
    for (const src of s.op === "filter" ? [s.where] : s.op === "derive" || s.op === "summarize" ? Object.values(s.set) : []) {
      text.push(src);
      for (const m of src.matchAll(/\d+(?:\.\d+)?/g)) used.push(Number(m[0]));
    }
  }
  const all = text.join(" ");
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(a));
  return [...hint.numbers].filter((h) => {
    if (h === hint.digits || h === 0 || h === 1 || !new RegExp(`(?<![\\d.])${String(h).replace(".", "\\.")}(?![\\d]|\\.\\d)`).test(sentence.replace(/(?<=\d),(?=\d{3})/g, ""))) return false;
    if (h === 24 && /minutes_between|hours_between/.test(all)) return false;
    return !used.some((u) => near(u, h) || near(u, h / 100) || near(u, 1 + h / 100) || near(u, 1 - h / 100) || near(u, h + 1) || near(u, h - 1) || unitsIn(hint.text).some((k) => near(u, h * k)) || near(u, h / 60) || near(u, h * 7));
  });
}

export const trustIn = (recipe: Recipe, perColumn: number, sentence: string): Trust => (perColumn > GUESS ? "guess" : perColumn > DOUBT || inferred(recipe, sentence).length || unused(recipe, sentence).length ? "check" : "sure");
