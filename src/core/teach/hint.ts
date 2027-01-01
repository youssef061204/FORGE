/** What a person's own sentence about the report says, read by rule. */
import type { Recipe } from "../recipe/schema";

export type Hint = { text: string; /** "outside 6.5 to 8.5" */ ranges?: { from: number; to: number; out: boolean }[]; numbers: Set<number>; words: Set<string>; strict?: boolean; digits?: number; values?: Set<string>; columns?: string[]; allColumns?: string[]; dates?: string[]; near?: Map<number, Set<string>>; /** numbers read from the report's own labels, such as "50+" */ labels?: Map<number, Set<string>>; /** the sentence with its times of day left in */ clock?: string; /** values the sentence rules out: "not cancelled" */ not?: Set<string>; /** the sentence gives a second thing to sort by */ ties?: boolean; order?: "up" | "down" | "some"; orderWords?: string; limits?: Map<number, Set<string>>; window?: "ahead" | "behind" | "past" };
export const NO_HINT: Hint = { text: "", numbers: new Set(), words: new Set() };

const COUNT_WORDS: Record<string, number> = { once: 1, twice: 2, thrice: 3, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12, twenty: 20 };

/** "Over ten minutes" as "over 10 minutes". */
const inDigits = (s: string) => s.replace(/\b(two|three|four|five|six|seven|eight|nine|ten|twenty)\b/gi, (w) => String(COUNT_WORDS[w.toLowerCase()]));

export function hintFrom(text: string): Hint {
  // 200k is 200000, 1.5m is 1500000.
  text = text.replace(/\b(\d+(?:\.\d+)?) ?(k|m|thousand|million)\b(?! ?(?:per|\/))/gi, (all, n: string, u: string) => (/^(k|t)/i.test(u) ? String(Number(n) * 1e3) : /million/i.test(u) || Number(n) < 100 && /^m$/.test(u) === false && u === "M" ? String(Number(n) * 1e6) : all));
  text = text.replace(/\bhalf(?:[- ]price| off| the price)\b/gi, (all) => `${all} (0.5)`).replace(/\bdouble\b/gi, "double (2)");
  // "Two weeks" in a file of dates is 14 days.
  const spans = text.replace(/\b(\d+|one|two|three|four|six|eight) weeks?\b(?! (?:old|number))/gi, (all, n: string) => { const k = COUNT_WORDS[n.toLowerCase()] ?? Number(n); return `${k * 7} days`; }).replace(/\b((?:more|less|older|longer|over|under|within|past|last|next|least)(?: than)?(?: the)?) (?:an? |one )?(week|month|year)\b(?! of)/gi, (all, lead: string, u: string) => (/\b(?:past|last|next)$/i.test(lead) || (/\bthe$/i.test(lead) && !/within/i.test(lead)) || !/ (?:an?|one) \w+$/i.test(all) ? all : `${lead} ${({ week: 7, month: 30, year: 365 } as Record<string, number>)[u.toLowerCase()]} days`)).replace(/\ba fortnight\b/gi, "14 days").replace(/\bhalf an hour\b/gi, "30 minutes");
  // File names and date patterns aren't conditions, nor is "dates like Mon 4 Jan".
  const t = spans.replace(/\b(like|as) (?:(?:mon|tue|wed|thu|fri|sat|sun)\w*,? )?\d{1,2}(?:st|nd|rd|th)? (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*(?: \d{2,4})?/gi, "$1 ").replace(/[\w-]+\.(?:csv|tsv|json|txt|log|xlsx)\b/gi, " ").replace(/\b(?:YYYY|HH)[-:\w]*/g, " ").replace(/\b\d{1,2}(?::\d\d)?\s?(?:am|pm)\b|\b\d{1,2}:\d\d\b/gi, " ").replace(/\b(like|such as|for example|for instance|e\.g\.)\s*:\s*[^\n]*?(?=\.\s+[A-Z]|$)/gi, "$1 ").replace(/\b(like|such as|e\.g\.|for example) [^\s]*\d[^\s]*/gi, "$1 ").replace(/\b(like|such as|e\.g\.|for example|looks? like)\b:?\s*(["“][^"”]*["”]|'[^']*')/gi, "$1 ");
  const numbers = new Set<number>();
  for (const m of t.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const n = Number(m[0].replaceAll(",", ""));
    if (Number.isFinite(n)) numbers.add(n);
  }
  const words = new Set(t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1));
  for (const w of words) if (COUNT_WORDS[w] && !new RegExp(`\\b${w} (decimal|row|object|line|file|column|list|part|table|month|week|sheet)`, "i").test(t)) numbers.add(COUNT_WORDS[w]);
  // "30 to 49, 50 and over": the 49 says nothing the 50 doesn't.
  for (const m of t.matchAll(/\d+\s?(?:-|–|to)\s?(\d+)/g)) if (numbers.has(Number(m[1]) + 1)) numbers.delete(Number(m[1]));
  const over = /\b(over|above|more than|greater than|longer than|exceed\w*|under|below|less than|fewer than|past|after|before)\b/i.test(t);
  const from = /\b(at least|at most|or more|or less|or higher|or above|minimum|maximum|no more than|no less than|up to|from)\b/i.test(t);
  const places = /\b(one|two|three|\d) decimals?\b|\b(whole|nearest) (number|integer|whole)/i.exec(t);
  const window = /\b(from today|today (or|through|and|up|until)|next \d+ days|(coming|within) \d+ days|within the next|days from now)/i.test(t) ? "ahead" : /\b(last|past|previous) \d+ days\b/i.test(t) ? "behind" : /\b(overdue|expired|past (its|their|the|due)|no longer|has gone|have gone|has passed|have passed|ran out|run out|lapsed|too late|before today|in the past|already due|late)\b/i.test(t) ? "past" : undefined;
  // "First-choice votes …, winner first": the one that names a direction, or the last one said.
  const firsts = [...t.replace(/\bfirst[ _-](name|day|date|week|time|order|zero|character|letter|digit|\d+)\b/gi, " ").matchAll(/\b((?:\w+[ -]){0,4}?)(first|descending|ascending|high to low|low to high|a to z|alphabetical\w*)\b/ig)];
  const first = firsts.find((m) => m[1] && WAYS.test(m[1])) ?? firsts.at(-1);
  const ordered = /\b(?:sort(?:ed)?|order(?:ed)?|ranked|arranged|in order)\s*(?:by|of)\s+((?:\w+ ?){1,4})/i.exec(t);
  const said = `${first?.[0] ?? ""} ${ordered?.[1] ?? ""}`;
  const order = !first && !ordered ? undefined : /\b(biggest|highest|largest|most|latest|newest|longest|greatest|top|best|descending|high to low|recent|winner|winning|heaviest|busiest|dearest|richest|slowest|strongest|highest|popular|worst)\b/i.test(said) ? "down" : /\b(smallest|lowest|oldest|earliest|fewest|soonest|shortest|cheapest|least|ascending|low to high|a to z|alphabetical|quickest|fastest|lightest|nearest|next\w*)\b/i.test(said) ? "up" : "some";
  // "49 or more" and "over 49" split the same numbers differently.
  const limits = new Map<number, Set<string>>();
  const mark = (n: string, ops: string[]) => limits.set(Number(n.replaceAll(",", "")), new Set(ops));
  const N = "[$€£]?(\\d+(?:,\\d{3})*(?:\\.\\d+)?)%?";
  for (const [re, ops] of [
    [`${N}(?: [a-z]+)? (?:or|and) (?:more|higher|above|over|older|longer|later|up)\\b`, [">=", "<"]],
    [`(?:at least|no less than|no fewer than|minimum(?: of)?|from)(?: of)? ${N}`, [">=", "<"]],
    [`${N}(?: [a-z]+)? (?:or|and) (?:less|fewer|lower|below|under|younger|shorter|earlier)\\b`, ["<=", ">"]],
    [`(?:at most|no more than|up to|maximum(?: of)?) ${N}`, ["<=", ">"]],
    [`(?<!no )(?:over|above|more than|greater than|longer than|older than|exceed\\w*|beyond) ${N}(?! (?:\\w+ )?or (?:more|less))`, [">", "<="]],
    [`(?<!no )(?:under|below|less than|fewer than|shorter than|younger than) ${N}`, ["<", ">="]],
  ] as [string, string[]][]) for (const m of inDigits(t).matchAll(new RegExp(re, "gi"))) mark(m[1], ops);
  return {
    text: t,
    clock: text,
    ties: /\bties?\b|\bthen by\b|\band then\b|\b(?:order|sort|sorted|ordered)\b[^.;]{0,30}\b(?:date|day|name|team|class)\b and\b/i.test(t),
    order,
    orderWords: said.toLowerCase(),
    limits,
    ranges: [...t.matchAll(/\b(outside|not between|between|within|inside|from)(?: of| the range)? [$€£]?(\d[\d,]*(?:\.\d+)?) ?(?:-|–|to|and|up to|until|till) ?[$€£]?(\d[\d,]*(?:\.\d+)?)/gi)].map((m) => ({ out: /^(outside|not)/i.test(m[1]), from: Number(m[2].replaceAll(",", "")), to: Number(m[3].replaceAll(",", "")) })).filter((r) => r.from < r.to).concat(/\btomorrow (?:or|and) the (?:day after|next day|following day)\b/i.test(t) ? [{ out: false, from: 1, to: 2 }] : /\btoday (?:or|and) tomorrow\b/i.test(t) ? [{ out: false, from: 0, to: 1 }] : []),
    dates: [...t.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].map((m) => m[0]),
    window,
    numbers,
    words,
    strict: over && !from ? true : from && !over ? false : undefined,
    digits: places ? (places[1] ? (COUNT_WORDS[places[1].toLowerCase()] ?? Number(places[1])) : 0) : undefined,
  };
}

const WAYS = /\b(biggest|highest|largest|most|latest|newest|longest|greatest|top|best|descending|high to low|recent|winner|winning|heaviest|busiest|dearest|richest|slowest|strongest|highest|popular|worst|smallest|lowest|oldest|earliest|fewest|soonest|shortest|cheapest|least|ascending|low to high|a to z|alphabetical|quickest|fastest|lightest|nearest|next\w*)\b/i;
const plainWords = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Notes which of the files' own values and columns the sentence names. */
export function readAgainst(hint: Hint, columns: { name: string; values: string[] }[]): Hint {
  if (!hint.text.trim()) return hint;
  const named = new Set(columns.flatMap((c) => plainWords(c.name)));
  const spoken = ` ${plainWords(hint.text).join(" ")} `;
  const values = new Set<string>();
  // "Furnished flats" means furnished == 'yes'.
  for (const c of columns) {
    const different = [...new Set(c.values.map((v) => v.toLowerCase()))];
    const yes = different.find((v) => /^(yes|true|y)$/.test(v));
    if (!yes || different.length > 3 || !different.every((v) => /^(yes|no|true|false|y|n|)$/.test(v))) continue;
    const name = plainWords(c.name).filter((w) => !/^(is|has|was)$/.test(w)).join(" ");
    if (name && [name, `${name}s`, `${name}es`].some((w) => spoken.includes(` ${w} `)) && !new RegExp(` (not|un|non|without|no) ${name} `).test(spoken)) values.add(`${c.name}=${yes}`);
  }
  // Which column each number in the sentence stands beside.
  const near = new Map<number, Set<string>>();
  const tokens = hint.text.toLowerCase().match(/[\p{L}]+|\d[\d,.]*\d|\d/gu) ?? [];
  // "Over 25 with no receipt": a yes-or-no column can't be what the 25 is about.
  const counted = columns.filter((c) => !c.values.length || c.values.some((v) => /\d/.test(v)));
  tokens.forEach((t, i) => {
    const n = /^\d/.test(t) ? Number(t.replaceAll(",", "")) : COUNT_WORDS[t];
    if (n === undefined || !Number.isFinite(n)) return;
    let best = 99;
    for (const c of counted) {
      const last = plainWords(c.name);
      for (let k = Math.max(0, i - 6); k <= Math.min(tokens.length - 1, i + 3); k++) {
        if (!last.some((w) => (w.length > 2 || last.length === 1) && (tokens[k] === w || tokens[k] === `${w}s` || w === `${tokens[k]}s`))) continue;
        const gap = k > i ? k - i : (i - k) * 1.01;
        if (gap > best) continue;
        if (gap < best) near.set(n, new Set());
        best = gap;
        near.get(n)!.add(c.name);
      }
    }
  });
  for (const c of columns) {
    const different = [...new Set(c.values)];
    if (different.length > 12 || different.length > c.values.length * 0.8 + 1) continue;
    for (const v of different) {
      const w = plainWords(v).join(" ");
      if (!w || /^\d+$/.test(w) || named.has(w) || (!spoken.includes(` ${w} `) && !(w.length > 3 && spoken.includes(` ${w}s `)))) continue;
      if (w.length > 2 || new RegExp(`(?<![\\w])${v.replace(/[^\w ]/g, ".")}(?![\\w])`).test(hint.text)) values.add(w);
    }
  }
  // "aren't cancelled", "cancelled ones don't count", "everything except refunds".
  const not = new Set<string>();
  const low = hint.text.toLowerCase().replace(/[’]/g, "'");
  for (const v of values) {
    const w = v.split("=").at(-1)!.replace(/[^\w ]/g, ".");
    if (new RegExp(`(?:\\b(?:not|except|excluding|without|ignor\\w*|other than|apart from|leave out|leaving out|skip\\w*|never|no)|n't)(?: (?:the|any|for|been|count|counting|include|including|yet|from|in|those|ones|that|are|were|marked|as|a))* \\(?${w}|${w}\\w*(?: \\w+){0,3} (?:don't|doesn't|do not|does not|aren't|isn't) (?:count|matter|included?)`).test(low)) not.add(v);
  }
  return { ...hint, not, near, values, allColumns: [...new Set(columns.map((c) => c.name))], columns: columns.map((c) => c.name).filter((n) => { const w = plainWords(n).join(" "); return spoken.includes(` ${w} `) || (w.length > 3 && (spoken.includes(` ${w}s `) || spoken.includes(` ${w}es `))); }) };
}

/** Limits written into the report's own labels: "50+", "30-49", "under 30". */
export function labelLimits(labels: string[]): Map<number, Set<string>> {
  const out = new Map<number, Set<string>>();
  for (const l of labels) {
    for (const [n, ops] of hintFrom(l).limits ?? []) out.set(n, ops);
    const plain = l.replace(/(\d+(?:\.\d+)?)k\b/gi, (_, n: string) => String(Number(n) * 1000));
    const open = /(\d+(?:\.\d+)?)\s?\+/.exec(plain) ?? /^\D*(\d+(?:\.\d+)?)\s?(?:-|–|to)\s?\d/.exec(plain);
    if (open) out.set(Number(open[1]), new Set([">=", "<"]));
  }
  return out;
}

/** How many of the file's units one of the sentence's may be: minutes said, seconds written. */
export const unitsIn = (text: string): number[] => [1, ...(/\b(minutes?|mins?|hours?|hrs?)\b/i.test(text) ? [60] : []), ...(/\bhours?\b/i.test(text) ? [3600] : []), ...(/\bdays?\b/i.test(text) ? [24] : []), ...(/\b(seconds?|kg|kilos?|kilograms?|km|kilomet\w+|tonnes?|lit\w+|met(?:er|re)s?)\b/i.test(text) ? [1000] : []), ...(/\b(met(?:er|re)s?|pounds?|dollars?|euros?)\b/i.test(text) ? [100] : [])];

export type SaidBand = { label: string; /** where the next band begins */ op?: "<" | "<="; to?: number };
/** "Under 1 is new, 1 to 2 is regular, 3 or more is veteran"; "pass for 70 or more and fail below". */
export function saidBands(text: string): SaidBand[] | undefined {
  const N = "[$€£]?(\\d+(?:,\\d{3})*(?:\\.\\d+)?)%?";
  const unit = "(?: (?:days?|years?|months?|weeks?|hours?|minutes?|points?|marks?|kg|km|miles?|units?|percent))?";
  const num = (s: string) => Number(s.replaceAll(",", ""));
  const found: { label: string; lo?: number; over?: boolean; hi?: number; under?: boolean; rest?: "low" | "high" | "any" }[] = [];
  for (const clause of inDigits(text).replace(/(\d),(?=\d{3})/g, "$1").split(/[,;:.](?!\d)|\band\b(?! (?:over|above|up|under|below|more|older|less))|\bbut\b|\bor\b(?= \w+ (?:if|when|for|over|under|from|at))/i)) {
    let hit: Omit<(typeof found)[number], "label"> | undefined;
    let left = clause;
    for (const [re, make] of [
      [`(?:between |from )?${N} ?(?:-|–|to|and) ?${N}${unit}`, (m) => ({ lo: num(m[1]), hi: num(m[2]) })],
      [`${N}${unit} ?(?:\\+|(?:or|and) (?:more|over|above|higher|older|longer|up))`, (m) => ({ lo: num(m[1]) })],
      [`(?:at least|from) ${N}${unit}`, (m) => ({ lo: num(m[1]) })],
      [`(?:over|above|more than|longer than|older than) ${N}${unit}`, (m) => ({ lo: num(m[1]), over: true })],
      [`${N}${unit} (?:or|and) (?:less|under|below|fewer|lower|younger)|(?:up to|at most) ${N}${unit}`, (m) => ({ hi: num(m[1] ?? m[2]) })],
      [`(?:under|below|less than|fewer than|younger than) ${N}${unit}`, (m) => ({ hi: num(m[1]), under: true })],
      ["\\b(?:below|under|less)(?: that)?\\b", () => ({ rest: "low" })],
      ["\\b(?:above|over|more)(?: that)?\\b", () => ({ rest: "high" })],
      ["\\b(?:otherwise|the rest|everything else|anything else|all others|else)\\b", () => ({ rest: "any" })],
    ] as [string, (m: RegExpExecArray) => Omit<(typeof found)[number], "label">][]) {
      const m = new RegExp(re, "i").exec(clause);
      if (!m) continue;
      hit = make(m);
      left = clause.slice(0, m.index) + " " + clause.slice(m.index + m[0].length);
      break;
    }
    if (!hit) continue;
    const words = left.replace(/["'“”‘’]/g, " ").trim().split(/\s+/).filter((w, i, all) => w && !(w === "a" || (w === "A" && all.length > 1)) && !/^(is|are|for|if|when|as|means?|an|the|it|its|gets?|called|counts?|with|marked|took|takes?|lasted|scored?|has|have|had|labell?ed|then|of|to|in|say|=|-|–)$/i.test(w));
    if (!words.length || words.length > 3) continue;
    found.push({ label: words.join(" "), ...hit });
  }
  if (found.length < 2 || found.length > 8) return undefined;
  const low = found.map((f) => (f.rest === "low" ? -Infinity : f.rest === "high" ? Infinity : f.lo ?? (f.rest ? undefined : -Infinity)));
  // "Short under 2, medium up to 10": only the lowest of these has no floor.
  const tops = found.map((f, i) => ({ f, i })).filter(({ f }) => f.lo === undefined && f.hi !== undefined).sort((a, b) => a.f.hi! - b.f.hi!);
  tops.slice(1).forEach(({ i }, k) => { low[i] = tops[k].f.hi; });
  // "Otherwise" is whichever end nobody else took.
  found.forEach((f, i) => { if (f.rest === "any") low[i] = low.includes(-Infinity) ? Infinity : -Infinity; });
  const order = found.map((f, i) => ({ ...f, at: low[i]! })).sort((a, b) => a.at - b.at);
  const out: SaidBand[] = [];
  for (let i = 0; i < order.length; i++) {
    const [a, b] = [order[i], order[i + 1]];
    if (!b) { out.push({ label: a.label }); break; }
    if (b.at === a.at) return undefined;
    if (b.lo !== undefined) out.push({ label: a.label, op: b.over ? "<=" : "<", to: b.lo });
    else if (a.hi !== undefined) out.push({ label: a.label, op: a.under ? "<" : "<=", to: a.hi });
    else return undefined;
  }
  return out;
}

/** Ideas a sentence can name, and how each one looks in a recipe. */
const IDEAS: [RegExp, RegExp, number][] = [
  [/\b(average|mean|typical)\b/i, /\bmean\(/, 2],
  [/\bmedian\b/i, /\bmedian\(/, 3],
  [/\b(percent\w*|share|portion|proportion|%)/i, /sum\(num|\/ 100|\* 100|\bsum\(.*\/|\/.*\bsum\(/, 2],
  [/\bweekends?\b|\bsaturdays? (or|and) sundays?\b/i, /is_weekend/, 3],
  [/\b(from today|today (or|through|and|up|until)|next \d+ days|coming \d+ days|days from now)/i, /days_until\([^)]*\) >= 0|>= today/, 2],
  [/\b(overdue|past|expired|no longer|has gone|have gone|passed|lapsed|ago|today|tomorrow|yesterday|from now|upcoming|to come|still|for more than|nobody|next \d+|due|so far)\b/i, /days_until|today\(/, 1.6],
  [/\b(day of the month|\d+(st|nd|rd|th))\b/i, /\bday\(/, 2.5],
  [/\bhours?\b|o.clock|\btime of day\b|\b(am|pm)\b/i, /\bhour\(/, 1.5],
  [/\b(this|current|last|previous) (month|week|year)\b/i, /today\(\)/, 2.5],
  [/\bweeks?\b/i, /week_start|iso_week|weeks/, 2],
  [/\b(business|working|week) ?days?\b/i, /business/, 2.5],
  [/\b(months?|monthly)\b/i, /month|-\d\d-01'/, 1.2],
  [/\b(highest|largest|biggest|greatest|longest|most|top|best|latest|newest|recent|last|maximum|lowest|smallest|earliest|cheapest|oldest|first|fewest|least|minimum|shortest)\b/i, /\bdesc\b|"sort"|max\(|min\(|dedupe|limit/, 1.5],
  [/\b(different|distinct|unique|duplicates?|repeated|once)\b/i, /dedupe|count_distinct|summarize/, 1.5],
  [/\b(previous|before it|since the (one|last|reading)|change[sd]? (from|since)|day before|row before|month before|reading before)\b/i, /previous\(/, 1.5],
  [/\b(better|best|higher|larger|worse|lower|smaller) of\b/i, /greatest\(|least\(|max\(|min\(/, 1.5],
  [/\b(running|cumulative|so far|balance after)\b/i, /running_total\(/, 2],
  [/\b(upper ?case|capitals?|upper)\b/i, /upper\(/, 2],
  [/\b(lower ?case|lower)\b/i, /lower\(/, 2],
  [/\b(spaces?|trim|clean|tidy)\b/i, /trim\(/, 1],
  [/\b(empty|blank|missing|without)\b/i, /is_empty|is_null|coalesce|anti/, 1.5],
  [/\b(for|in|of|per) (each|every)\b/i, /summarize|dedupe/, 1.2],
  [/\b(per|each|every|by)\b/i, /summarize|dedupe|sort/, 0.5],
  [/\b(how many|number of|count)\b/i, /count|sum\(if/, 1],
  [/\b(total|sum|summed|add up|altogether)\b/i, /sum\(/, 1],
];

export const DIFFERENT = /\b(different|distinct|unique|separate|how many (?!rows|times)|each one once)\b/i;

/** How much a recipe disagrees with the sentence: 0 when everything in it was asked for. */
export function disagreement(recipe: Recipe, hint: Hint): number {
  if (!hint.text.trim()) return 0;
  const all = recipe.steps.filter((s) => !(s.op === "derive" && "original_order" in s.set));
  // "Under 40, 40-59, 60+": bands go from the lowest up, and nobody thinks to say so.
  const cut = new Set(all.flatMap((s) => (s.op === "derive" ? Object.values(s.set).flatMap((e) => /^if\((.+?) <=? /.exec(e)?.[1] ?? []) : [])));
  const lows = new Set(all.flatMap((s) => (s.op === "summarize" ? Object.entries(s.set).filter(([, e]) => cut.has(/^min\((.*)\)$/.exec(e)?.[1] ?? "")).map(([k]) => k) : [])));
  const byBand = (s: (typeof all)[number]) => s.op === "sort" && s.by.length === 1 && lows.has(s.by[0].replace(/^num\(|\)$/g, "").replace(/`/g, ""));
  const steps = !all.some(byBand) ? all : all.filter((s) => !byBand(s)).map((s) => (s.op === "summarize" ? { ...s, set: Object.fromEntries(Object.entries(s.set).filter(([k]) => !lows.has(k))) } : s));
  const groups = new Set(steps.flatMap((s) => (s.op === "summarize" ? s.by ?? [] : [])));
  // Groups listed from A to Z need no mention.
  const text = JSON.stringify(steps.filter((s) => !(s.op === "sort" && s.by.length === 1 && groups.has(s.by[0]))));
  let d = 0;
  for (const [said, done, weight] of IDEAS) {
    const [a, b] = [said.test(hint.text), done.test(text)];
    if (a && !b) d += weight;
    else if (b && !a) d += weight * 0.5;
  }
  const exprs = steps.flatMap((s) => (s.op === "filter" ? [s.where] : s.op === "derive" || s.op === "summarize" ? Object.values(s.set) : s.op === "limit" ? [String(s.n)] : []));
  const signs = exprs.join(" ; ");
  if (/count_distinct/.test(signs) && !DIFFERENT.test(hint.text)) d += 1.5;
  const used = new Set<number>();
  const spokenFor = exprs.join(" ").toLowerCase();
  for (const v of hint.values ?? []) {
    const [c, yes] = v.split("=");
    if (yes ? !new RegExp(`${c.toLowerCase()}\\W+== '${yes}'`).test(spokenFor) : !plainWords(spokenFor).join(" ").includes(v)) d += 1;
  }
  for (const e of exprs) {
    const plain = e.replace(/(?:round|floor|ceil)\((.*), \d+\)$/, "$1").replace(/'(?:[^'\\]|\\.)*'/g, (q) => {
      const inner = q.slice(1, -1).toLowerCase();
      if (/^[\s\W]*$/.test(inner)) return " ";
      const time = /^(\d\d):(\d\d)$/.exec(inner);
      if (time && new RegExp(`(?<!\\d)(?:${Number(time[1])}|${time[1]}|${Number(time[1]) % 12 || 12})(?::${time[2]}${time[2] === "00" ? "|(?!:?\\d)" : ""})`).test(hint.clock ?? hint.text)) return " ";
      if (/^\d{4}-\d{2}-\d{2}/.test(inner)) return hint.text.includes(inner.slice(0, 10)) || /\b(january|february|march|april|may|june|july|august|september|october|november|december|quarter|year|since)\b|\b20\d\d\b(?!-)/i.test(hint.text) ? " " : ((d += 1.2), " ");
      const parts = inner.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
      if (!parts.every((w) => hint.words.has(w) || [...hint.words].some((h) => h.length > 3 && (w.startsWith(h.slice(0, -1)) || h.startsWith(w.slice(0, -1)))))) d += 1.3;
      return " ";
    });
    for (const m of plain.matchAll(/(?<![\w`])\d+(?:\.\d+)?/g)) {
      const n = Number(m[0]);
      used.add(n);
      // "60+" may be written as 59 or less on the other side.
      if (Number.isInteger(n) && new RegExp(`(?:<=|>) ${n}(?![\\d.])`).test(plain)) { if (hint.numbers.has(n + 1)) { used.add(n + 1); continue; } }
      if (hint.numbers.has(n) || n === 0 || n === 1 || (n === 100 && /[*/] 100\b/.test(plain))) continue;
      if (unitsIn(hint.text).some((u) => u > 1 && hint.numbers.has(n / u))) { used.add(n / unitsIn(hint.text).find((u) => u > 1 && hint.numbers.has(n / u))!); continue; }
      // A percentage is often written as a factor.
      if ([...hint.numbers].some((h) => Math.abs(1 + h / 100 - n) < 1e-9 || Math.abs(1 - h / 100 - n) < 1e-9 || Math.abs(h / 100 - n) < 1e-9 || (/thousand/i.test(hint.text) && Math.abs(h / 1000 - n) < 1e-9))) {
        hint.numbers.forEach((h) => used.add(h));
        continue;
      }
      d += 1.3;
    }
  }
  // Columns the sentence names should be the ones at work, and the others mostly shouldn't.
  if (hint.columns?.length) {
    const body = JSON.stringify(steps.filter((s) => s.op !== "select" && s.op !== "rename").map((s) => ({ ...s, from: undefined, with: undefined, as: undefined })));
    const uses = (c: string) => new RegExp(`(?<![\\p{L}\\p{N}_])${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "u").test(body);
    const shown = new Set(recipe.outputs.flatMap((o) => (o.kind === "file" ? (o.columns ?? []) : [])));
    for (const c of hint.allColumns ?? []) {
      if (hint.columns.includes(c)) d += uses(c) ? 0 : shown.has(c) ? 0.2 : 0.7;
      else if (uses(c)) d += 0.6;
    }
  }
  // "Days per person": a second line for the same person should be added in.
  const per = (hint.allColumns ?? []).filter((c) => new RegExp(`\\b(?:per|for each|for every|at each|in each) ${plainWords(c).join("\\W+")}\\b`, "i").test(hint.text));
  if (per.length && !per.some((c) => [...groups].some((g) => g.replace(/`/g, "") === c)) && !/"dedupe"/.test(text)) d += 3;
  // "Biggest first" holds next month too, even when this file came that way already.
  const sorts = steps.filter((s, i) => s.op === "sort" && steps[i + 1]?.op !== "dedupe" && !(s.by.length === 1 && /^(original|group)_order$/.test(s.by[0])));
  const last = sorts.at(-1);
  // "sum_if_date_…" is a figure the search made up, not a date.
  const worked = (by: string) => steps.some((x) => x.op === "summarize" && Object.entries(x.set).some(([k, e]) => /^(sum|count|mean)\(/.test(e) && by.replace(/ desc$/, "").replace(/^num\(|\)$/g, "").replace(/`/g, "") === k));
  if (hint.order) {
    const by = last?.op === "sort" ? last.by[0] : undefined;
    if (!by) d += 2.5;
    else {
      if (hint.order !== "some" && by.endsWith(" desc") !== (hint.order === "down")) d += 2;
      const name = plainWords(by.replace(/ desc$/, "").replace(/^num\(|\)$/g, ""));
      const spoken = plainWords(hint.orderWords ?? "");
      if (spoken.some((w) => w.length > 3 && [...(hint.allColumns ?? []), ...recipe.outputs.flatMap((o) => (o.kind === "file" ? (o.columns ?? []) : []))].some((c) => plainWords(c).includes(w))) && !name.some((w) => spoken.some((x) => x === w || x === `${w}s` || w === `${x}s`))) d += 1;
    }
  } else if (last?.op === "sort" && !/"limit"/.test(text) && hint.text && !(last.by.length === 1 && groups.has(last.by[0])) && (worked(last.by[0]) || !/month|week|year|date|day/i.test(last.by[0]))) d += 0.8;
  // "The dearest thing still unsold" can't come from the sold ones alone.
  for (const c of hint.allColumns ?? []) {
    const stem = /^[a-z]{3,}/i.exec(c)?.[0];
    if (stem && new RegExp(`\\bun${stem}\\b`, "i").test(hint.text) && new RegExp(`not is_empty\\([^;'\\d]*\\b${stem}`, "i").test(signs) && !new RegExp(`(?<!not )is_empty\\([^;'\\d]*\\b${stem}`, "i").test(signs)) d += 5;
  }
  if (hint.ties && !(last?.op === "sort" && last.by.length > 1)) d += 1.5;
  if (/\bago\b/i.test(hint.text) && /days_until\([^)]*\) [<>]=? [1-9]/.test(signs)) d += 1.5;
  if (hint.window === "ahead" && /days_until\([^)]*\) [<>]=? -\d/.test(signs)) d += 1.5;
  for (const [n, cols] of hint.near ?? [])
    for (const m of exprs.join(" ; ").matchAll(new RegExp(`([^;]{0,60}?) (?:<=|>=|<|>|==) ${String(n).replace(".", "\\.")}(?![\\d.])`, "g"))) if (!/days_until|count|group_|between/.test(m[1]) && ![...cols].some((c) => m[1].includes(c))) d += 0.8;
  // "Older than 10 days" counts back from today, so the sign and the comparison both turn round.
  for (const [n, ops] of hint.limits ?? [])
    for (const m of signs.matchAll(new RegExp(`days_until\\([^)]*\\) (<=|>=|<|>) -${n}(?!\\d)`, "g"))) if (!ops.has(({ "<=": ">=", ">=": "<=", "<": ">", ">": "<" } as Record<string, string>)[m[1]])) d += 0.8;
  for (const [n, ops] of hint.limits ?? [])
    for (const m of exprs.join(" ; ").matchAll(new RegExp(`(days_until\\([^)]*\\) )?(<=|>=|<|>) -?${String(n).replace(".", "\\.")}(?![\\d.])`, "g"))) if (!m[1] && !ops.has(m[2])) d += 0.8;
  for (const n of hint.numbers) if (!used.has(n) && n !== hint.digits) d += 1.6;
  return d;
}
