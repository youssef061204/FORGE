/**
 * Routing, mostly by rule. The model proposes which capabilities a request
 * needs; a small lexicon of action phrases backs it up, so "email this to my
 * manager" can never be quietly turned into a saved file. A required
 * capability that isn't connected ends the build as CONNECT, with no program.
 */
import { CAPABILITIES, isConnected, type CapabilityId } from "../contracts/capabilities";
import type { Route } from "../events/types";
import { readIntent, withoutQuoted } from "./intent";

/** Capabilities a request clearly asks for, from its wording alone. */
export function lexicalNeeds(request: string): CapabilityId[] {
  return readIntent(request).effects;
}

export type RouteInput = {
  request: string;
  modelNeeds: CapabilityId[];
  feasible: boolean;
  missing: string;
  files: number;
  enabled?: Partial<Record<CapabilityId, boolean>>;
  reuse?: { toolId: string; name: string };
  extend?: { toolId: string; name: string };
  /** A question the intent reading proposed; asked only when the wording backs it up. */
  question?: string;
  /** Lowercased column names and short cell values: a word the data itself defines is not vague. */
  vocabulary?: Set<string>;
};
export type RouteDecision = { route: Route; reason: string; missing?: CapabilityId[]; question?: string; toolId?: string };

/** Verbs that must appear before a model's claim of an unconnected effect is believed. */
const ACTS: Partial<Record<CapabilityId, RegExp>> = {
  "email.send": /\b(send|shoot|forward|mail|e-?mail)\b[^.]{0,60}\b(to|over)\b/i,
  "calendar.create": /\b(schedule|book|invite|block)\b/i,
  "web.fetch": /\b(https?:|www\.|website|online|internet)/i,
  "chat.post": /\b(post|share|announce)\b/i,
  "sms.send": /\b(sms|text)\b/i,
  "sheet.write": /\b(google sheets?|excel online)\b/i,
  "drive.upload": /\b(upload|back up)\b/i,
  "payment.send": /\b(pay|transfer|wire)\b/i,
};
const NOTIFIES = /\b(notif(?:y|ication)|alert|ping me|let me know|tell me|remind me)\b/i;

export function decideRoute(input: RouteInput): RouteDecision {
  const intent = readIntent(input.request, { files: input.files });
  // The model may add an unconnected need only when the request has a verb for
  // it and the rules read nothing in that family: "urgent emails" is not a wish
  // to send email.
  const family = (id: CapabilityId) => id.split(".")[0];
  const read = new Set(intent.effects.map(family));
  const advisory = input.modelNeeds.filter(
    (n) => n in CAPABILITIES && (isConnected(n, input.enabled) || (!read.has(family(n)) && !!ACTS[n]?.test(withoutQuoted(input.request)) && !NOTIFIES.test(input.request))),
  );
  const needs = new Set<CapabilityId>([...advisory, ...intent.effects]);
  const missing = [...needs].filter((n) => !isConnected(n, input.enabled));
  if (missing.length)
    return {
      route: "CONNECT",
      missing,
      reason: `This needs ${missing.map((m) => CAPABILITIES[m].label.toLowerCase()).join(" and ")}, which isn't connected. FORGE won't substitute a file for it or claim it happened.`,
    };
  if (intent.outOfScope && !input.reuse)
    return { route: "UNSUPPORTED", reason: `${intent.outOfScope} isn't something FORGE can do: its tools read your data, compute results and ask connected services to act.` };
  // "No files were attached" is wrong when the data is right there.
  const mistaken = input.files > 0 && /\bno (?:\w+ ){0,3}(?:files?|data)\b|\bnot (?:attached|provided)\b/i.test(input.missing);
  if (!input.feasible && !mistaken)
    return { route: "UNSUPPORTED", reason: input.missing || "This isn't something a data recipe can do: recipes read your files and compute results, nothing more." };
  if (input.reuse) return { route: "REUSE", toolId: input.reuse.toolId, reason: `${input.reuse.name} already does this. No new program is needed.` };
  if (intent.missing && !input.extend) return { route: "CLARIFY", question: input.question || intent.missing, reason: "The request leaves out something the result depends on." };
  if (input.files === 0)
    return { route: "CLARIFY", question: "Which file should the tool work on? Drop one in or pick a sample.", reason: "No input file is attached yet." };
  if (input.extend) return { route: "EXTEND", toolId: input.extend.toolId, reason: `Changing ${input.extend.name}. The new version will need its own approval.` };
  const vague = undefinedJudgment(input.request, input.vocabulary);
  if (vague)
    return { route: "CLARIFY", question: input.question || `What should "${vague}" mean here? Name the column and the rule, for example "score above 8".`, reason: `"${vague}" could mean several things here, and the answer changes the result.` };
  return { route: "SYNTHESIZE", reason: "A new tool is needed. FORGE will draft several programs and test them against your data." };
}

/**
 * An evaluative word the request leaves undefined ("the important ones",
 * "clean up", "old rows"). A number or an explicit comparison defines it.
 */
const JUDGMENT =
  /\b(important|best|worst|good ones|bad ones|old|older|outdated|stale|obsolete|recent|relevant|interesting|significant|unusual|suspicious|strange|weird|odd ones|abnormal|(?:clean|tidy) (?:it |this |them |the \w+ |[\w-]+\.\w+ )?up|(?:clean|tidy|fix) up|key ones|main ones|top ones|(?:big|large|small|expensive|cheap|heavy|slow|popular|valuable|promising)(?= (?:ones|\w+s)\b))\b/i;
const DEFINED =
  /\d|:|\b(more than|less than|at least|at most|under|over|above|below|(?:older|newer|more|longer|less) than (?:an?|one|two|three|half)|before|after|since|between|equal|exactly|highest|lowest|largest|smallest|most|fewest|by (?:score|date|value|price|amount|count|total)|into|without|so that|so they|that is when|that's when|means?|where|whose|once|trim|lowercase|uppercase)\b/i;
export function undefinedJudgment(request: string, vocabulary?: Set<string>): string | undefined {
  const text = withoutQuoted(request);
  const m = JUDGMENT.exec(text);
  if (!m || DEFINED.test(text)) return undefined;
  const word = m[1].toLowerCase();
  if (vocabulary) {
    if (vocabulary.has(word)) return undefined;
    // "the best score" is defined by the score column.
    const next = text.slice(m.index + m[0].length).toLowerCase().match(/[a-z_]+/g)?.slice(0, 2) ?? [];
    if (/^(best|worst)$/.test(word) && next.some((w) => vocabulary.has(w) || vocabulary.has(w.replace(/s$/, "")))) return undefined;
  }
  return word;
}

/** Normalized request text for exact-reuse matching. */
export function requestKey(request: string): string {
  return request.toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "").trim();
}

const EDIT_HINT = /\b(update|change|modify|edit|adjust|extend|tweak|instead|also|now make|make it)\b/i;
/** The request asks for a different version of a tool, not for its result. */
export const changesTool = (request: string) => EDIT_HINT.test(request);

/** An explicit edit of an existing tool: names it, or edits the last one. */
export function findExtendTarget(request: string, tools: { toolId: string; name: string }[], lastToolId?: string) {
  const lower = request.toLowerCase();
  const named = tools.find((t) => lower.includes(t.name.toLowerCase()));
  if (named && EDIT_HINT.test(request)) return named;
  if (lastToolId && /\b(the|this|that) (\w+ )?tool\b/i.test(request) && EDIT_HINT.test(request)) return tools.find((t) => t.toolId === lastToolId);
  return undefined;
}
