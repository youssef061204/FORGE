/**
 * A typed reading of the request, made by rule before any model runs. It says
 * which effects are asked for (reading mail, drafting and sending are three
 * different things), whether each item is handled once, how the clock is
 * involved, and which optional operations the wording gives evidence for. The
 * router checks the effects against what is connected; the draft grammar and
 * the counterexample checks use the rest. Rules are about English, never about
 * a particular task.
 */
import type { CapabilityId } from "../contracts/capabilities";
import type { StepOp } from "../recipe/schema";

export type TypedIntent = {
  /** Effects and reads outside the attached files that the words ask for. */
  effects: CapabilityId[];
  /** Act once per item across runs. */
  once: boolean;
  /** Depends on the current date or time. */
  clock: boolean;
  /** The result has an order the person cares about. */
  ordered: boolean;
  /** The result is cut to some rows. */
  limited: boolean;
  /** Something no data recipe can do, in a few words. */
  outOfScope?: string;
  /** What to ask before building, when an essential part is missing. */
  missing?: string;
};

/** Text the person quotes, and file names, are content rather than instructions. */
export function withoutQuoted(request: string): string {
  return request.replace(/\b[\w][\w-]*\.(?:csv|tsv|jsonl?|txt|text|md|log)\b/gi, "datafile").replace(/(^|[\s(:])(['"“‘])(?=\S)[^'"”’]{0,200}?(?:'(?=[\s.,;:)]|$)|["”’])/g, "$1quoted");
}

const MAIL = "(?:e-?mails?|mails?|messages?)";
const ADDRESS = "[\\w.+-]+@[\\w-]+\\.[\\w.]+";
const NOT_MAIL = /\b(notification|alert|ping|reminder|heads[- ]up|nudge)\b/i;

function mailEffects(text: string): CapabilityId[] {
  const found = new Set<CapabilityId>();
  // "still drafting" is a status, not an instruction.
  const drafting = /(?<!\b(?:still|is|are|was|were|be|being|been|currently|status)\s)\bdraft(?:s|ing)?\b/i.test(text) && !/\b(?:do not|don't|never|without)\b[^.,;]{0,20}\bdraft/i.test(text) && !/\bdraft nothing\b/i.test(text);
  if (drafting) found.add("email.draft");
  const imperative = "(?:^|[.;:,!?]\\s*|\\b(?:and|then|please|to|also|can you|could you)\\s+)";
  const send =
    new RegExp(`${imperative}(?:e-?mail|mail|forward)\\s+(?!(?:addresses|address|column|subjects?|from|domains?|and|or|with|is|are)\\b)\\S`, "i").exec(text) ??
    new RegExp(`\\bsend(?:ing)?\\b(?!\\s+me\\b)[^.]{0,60}\\b(?:to\\s+(?:\\w+\\s+){0,4}(?:at\\s+)?${ADDRESS}|(?:an?|the|this|that|one|each|every)\\s+(?:\\w+\\s+){0,2}e-?mail\\b)`, "i").exec(text) ??
    /\bsend\s+(?:it|them|this|that|everyone|each \w+|all \w+)?\s*(?:by|via|as an?)\s+(?:e-?mail|attachment)/i.exec(text) ??
    /\bsend\s+(?:an?\s+)?(?:\w+\s+)?e-?mail\b/i.exec(text) ??
    /\bas an? (?:e-?mail )?attachment\b/i.exec(text);
  if (send && !drafting && !NOT_MAIL.test(send[0]) && !/\b(?:do not|don't|never|without|not)\s+(?:\w+\s+){0,2}$/i.test(text.slice(0, send.index + 1))) found.add("email.send");
  const reading = [
    /\b(?:my|the)\s+(?:\w+\s+)?(?:inbox|mailbox|gmail|outlook)\b/i,
    new RegExp(`\\b(?:my|unread|new|recent|incoming|latest)\\s+(?:\\w+\\s+)?${MAIL}\\b`, "i"),
    /\be-?mails?\s+(?:that\s+)?(?:i|we)(?:'ve| have)?\s+(?:got|get|received|sent)\b/i,
    /\b(?:sent|send|written to|wrote to|e-?mailed)\s+(?:to\s+)?me\b(?=[^.]*\be-?mail|\?)/i,
    /\bnot e-?mailed me\b/i,
    new RegExp(`\\be-?mails?\\s+from\\s+(?:${ADDRESS}|my\\b)`, "i"),
    /\b(?:each|every|all|which|how many)\s+(?:of\s+)?(?:\w+\s+)?e-?mails?\s+(?:whose|with|that|from|did|in|older|received|about)\b/i,
    /\bread (?:my )?e-?mails?\b/i,
  ];
  if (reading.some((r) => r.test(text))) found.add("email.read");
  return [...found];
}

/** Effects other than mail: each pattern is an instruction with its object. */
const EFFECTS: { id: CapabilityId; patterns: RegExp[] }[] = [
  {
    id: "calendar.create",
    patterns: [
      /\b(?:create|add|put|schedule|book|insert|enter|block)\b[^.]{0,60}\b(?:on|in|to|into)\s+(?:my |the |our )?(?:\w+ )?(?:calendar|agenda|diary)\b/i,
      /\b(?:create|add|make|book|schedule)\s+(?:an?|one|new|\w+)?\s*(?:calendar )?(?:events?|invites?|appointments?)\b/i,
    ],
  },
  {
    id: "calendar.read",
    patterns: [
      /\b(?:on|in|from|read|check|look at)\s+(?:my|our|the)\s+(?:\w+ )?calendar\b/i,
      /\b(?:my|our|today's|tomorrow's|this week's|next week's)\s+(?:next |other )?(?:calendar|meetings|appointments|agenda)\b/i,
      /\bcalendar events?\b/i,
      /\bmy (?:schedule|agenda|diary)\b/i,
    ],
  },
  {
    id: "web.fetch",
    patterns: [/\b(?:fetch|download|scrape|crawl|pull|check|read|open|get)\b[^.]{0,40}\b(?:website|web ?page|the web|internet|online|url)\b/i, /\b(?:fetch|download|scrape|crawl|pull|get|open|read|check|from|at)\s+(?:the\s+\w+\s+)?https?:\/\/\S+/i],
  },
  { id: "chat.post", patterns: [/\b(?:post|send|message|share|announce|write)\b[^.]{0,80}\b(?:slack|discord|microsoft teams|telegram|whatsapp|(?:team|group|chat|general)[\w -]{0,12}(?:channel|chat))\b/i] },
  { id: "sms.send", patterns: [/\b(?:text message|sms)e?s?\b/i, /(?:^|[.;,!?]\s*|\b(?:and|then|please)\s+)text\s+(?:me|him|her|them|us|everyone|everybody|each|every|all|my|our|the (?:\w+ )?(?:team|customers?|clients?|people|members|staff))\b/i] },
  { id: "sheet.write", patterns: [/\bgoogle sheets?\b/i, /\bupdate (?:my|the) (?:online )?spreadsheet\b/i] },
  { id: "drive.upload", patterns: [/\b(?:upload|back up|sync|save|copy)\b[^.]{0,50}\b(?:google drive|dropbox|s3|onedrive|icloud|cloud)\b/i, /\bupload\b/i] },
  { id: "payment.send", patterns: [/(?:^|[.;,!?]\s*|\b(?:and|then|please)\s+)(?:pay|transfer|wire|refund)\s+(?:all |each |every |the |my |our |back |\$|\d)/i, /\b(?:send|transfer|wire)\b[^.]{0,20}\b(?:money|payments?|funds|\$\d)/i] },
];

/** Work whose result is not a function of the data: judged by the verb and its object. */
const OUT_OF_SCOPE: [RegExp, string][] = [
  [/\btranslat(?:e|ion)\b/i, "Translating text"],
  [/\b(?:paraphrase|rewrite|rephrase|proofread)\b[^.]{0,30}\b(?:text|email|essay|paragraph|letter|review|notes?|article)s?\b/i, "Rewriting prose"],
  [/\b(?:draw|paint|sketch|illustrate|photoshop)\b/i, "Making pictures"],
  [/\b(?:generate|create|make|design)\b[^.]{0,20}\b(?:image|picture|logo|illustration|photo|video|song|music)s?\b/i, "Making media"],
  [/\b(?:predict|forecast|foresee)\b/i, "Predicting the future"],
  [/\b(?:book|reserve)\b[^.]{0,30}\b(?:flights?|hotels?|tables?|tickets?|cabs?|taxis?|trains?)\b/i, "Booking travel or tables"],
  [/(?:^|[.;,!?]\s*|\b(?:and|then|please)\s+)(?:call|phone|ring)\s+(?:my|the|our|a|an|mum|mom|dad)\b(?![^.]*\b(?:file|column|result|output)\b)/i, "Making phone calls"],
  [/\b(?:turn (?:on|off)|switch (?:on|off)|dim|lock|unlock|water|vacuum|heat|cool|open|close)\s+(?:up\s+)?(?:the|my|all the|our)\s+(?:[\w-]+\s+){0,2}(?:lights?|lamps?|doors?|garden|plants|lawn|house|thermostat|heating|blinds|curtains|garage|gate|car|oven|tv|fan)\b/i, "Controlling devices"],
  [/\b(?:order|buy|purchase)\s+(?:me\s+)?(?:some|a|an|more|new)\b/i, "Buying things"],
];

export const ONCE = /\b(once|new|newly|haven'?t|have not|hasn'?t|not yet|already|again|unseen|first time|each time|whenever|when(?:ever)? (?:a|an|the|any|something|someone)|as soon as)\b/i;
const CLOCK =
  /\b(today|tonight|tomorrow|yesterday|now|current(?:ly)?|overdue|past due|past (?:its|their|the) (?:due|eta)|expir\w+|overrun|late|soon|upcoming|ago|remaining|already|this (?:week|month|year|morning|afternoon|evening)|(?:next|last|past|coming|previous|within|in the next)\s+(?:the\s+)?(?:next\s+)?(?:\d+|one|two|three|few|an?)?\s*(?:minutes?|hours?|days?|weeks?|months?|years?|calendar|event|meeting)|(?:older|newer|more|longer|less) than (?:an?|one|two|\d+) (?:minutes?|hours?|days?|weeks?|months?)|for (?:over|more than) (?:an?|one|two|\d+) (?:minutes?|hours?|days?)|days (?:until|left|late)|haven'?t \w+ (?:in|for) )\b/i;
const ORDERED =
  /\b(sort(?:ed|s)?|order(?:ed)? (?:by|from)|in (?:\w+ ){0,3}order|rank(?:ed|ing)?|(?:highest|lowest|largest|smallest|biggest|most|fewest|least|newest|oldest|earliest|latest|longest|shortest|cheapest|best|worst|most expensive)(?: \w+)?(?: first| last)?|ascending|descending|alphabet\w*|chronological\w*|first to last|a to z|z to a|top|bottom|next|high to low|low to high|biggest first|by (?:date|time|name) order)\b/i;
const LIMITED =
  /\b(top|first|last|next|only the|just the|bottom|limit|at most|up to|highest|lowest|largest|smallest|biggest|longest|shortest|most|least|fewest|earliest|latest|newest|oldest|best|worst|cheapest|a single|one of|random|sample|\d+ (?:\w+ )?(?:rows?|lines?|items?|records?|entries))\b/i;

/** Some instructions name an act but not what it acts on, or where it goes. */
function missingPart(text: string, files: number, hasSink: boolean): string | undefined {
  const t = text.trim().replace(/[.!?]+$/, "");
  if (/^(?:please\s+)?(?:send|share|forward|deliver)\s+(?:me\s+)?(?:the|my|this|that|our|a)?\s*(?:\w+\s+)?(?:report|file|summary|results?|list|document|update|numbers?)$/i.test(t)) return "Where should it go, and which file is it? For example a notification here, or a draft email to an address.";
  if (/^(?:please\s+)?(?:make|build|create|write|do|give me|prepare)\s+(?:me\s+)?(?:the|a|my|an)?\s*(?:usual\s+|weekly\s+|monthly\s+|daily\s+)?(?:summary|report|overview|analysis|chart|dashboard|thing|table|list)$/i.test(t)) return "What should it contain? Name the columns and how rows should be grouped or filtered.";
  if (/^(?:please\s+)?(?:clean|tidy|fix|sort|organi[sz]e|process|handle)\s+(?:up\s+)?(?:it|this|the (?:data|file|list|table))(?:\s+up)?$/i.test(t)) return "What should change in it? For example which column to sort by, or which rows to remove.";
  void files;
  void hasSink;
  return undefined;
}

export function readIntent(request: string, context: { files?: number; connected?: CapabilityId[] } = {}): TypedIntent {
  const text = withoutQuoted(request);
  const effects = new Set<CapabilityId>(mailEffects(text));
  for (const e of EFFECTS) if (e.patterns.some((p) => p.test(text)) && !forbidden(text, e.id)) effects.add(e.id);
  // Creating events on the calendar is not reading it, unless existing events are mentioned too.
  if (effects.has("calendar.create") && !/\b(?:overlap|clash|conflict|free|busy|existing|already)\b/i.test(text)) effects.delete("calendar.read");
  const outOfScope = OUT_OF_SCOPE.find(([p]) => p.test(text))?.[1];
  return {
    effects: [...effects],
    once: ONCE.test(text),
    clock: CLOCK.test(text),
    ordered: ORDERED.test(text),
    limited: LIMITED.test(text),
    outOfScope,
    missing: missingPart(text, context.files ?? 0, !!context.connected?.length),
  };
}

const FAMILY_VERB: Partial<Record<CapabilityId, string>> = {
  "calendar.create": "create|add|schedule|book",
  "chat.post": "post|message|send",
  "sms.send": "text|sms|send",
  "payment.send": "pay|transfer|send",
  "drive.upload": "upload",
  "web.fetch": "fetch|download|scrape",
};
/** "do not post anything to Slack" is a prohibition, not a need. */
function forbidden(text: string, id: CapabilityId): boolean {
  const verbs = FAMILY_VERB[id];
  return !!verbs && new RegExp(`\\b(?:do not|don't|never|without)\\s+(?:\\w+\\s+)?(?:${verbs})`, "i").test(text);
}

/**
 * The optional steps a draft may use. Each needs evidence in the wording or
 * the inputs, which keeps a small model from padding a finished program with
 * steps nobody asked for.
 */
export function allowedSteps(request: string, intent: TypedIntent, inputs: { count: number; text: boolean; lists: boolean }): StepOp[] {
  const t = request;
  const ops: StepOp[] = ["filter", "derive", "select", "summarize", "sort"];
  if (/\b(renam\w+|call(?:ed)?|instead of|to|as)\b/i.test(t)) ops.push("rename");
  if (/\b(remov\w+|drop|without|delete|leave out|except|exclud\w+|strip|hide|omit)\b/i.test(t)) ops.push("drop");
  if (/\b(duplicat\w*|repeat\w*|unique|distinct|different|once|latest|newest|most recent\w*|earliest|first|last|again|highest|lowest|best|fastest|current|every|each|top|versions?|longest|shortest|cheapest|largest|smallest)\b/i.test(t)) ops.push("dedupe");
  if (inputs.count > 1 || /\b(manager|parent|same (?:table|file)|previous|compared? (?:to|with))\b/i.test(t)) ops.push("join");
  if (inputs.count > 1) ops.push("union");
  if (inputs.lists || /[;|,]/.test(t) || /\b(split|words?|tags?|items|each \w+ in|separated|list)\b/i.test(t)) ops.push("unnest");
  if (inputs.text || /\blines?\b/i.test(t)) ops.push("lines");
  ops.push("match");
  if (intent.limited || /\b\d+\b/.test(t)) ops.push("limit");
  if (intent.once) ops.push("unseen");
  if (/\b(overlap\w*|clash\w*|conflict\w*|double[- ]?book\w*|collid\w*|collision|same time|at once)\b/i.test(t)) ops.push("overlaps");
  if (/\b(?:each|every)\s+(?:\w+\s+)?(?:days?|weeks?|months?|years?)\b[^.]*\b(?:starting|until|through|last)\b/i.test(t) || /\b(repeat\w*|recur\w*|occurrences?|how often|every (?:date|day it))\b/i.test(t)) ops.push("occurrences");
  return ops;
}
