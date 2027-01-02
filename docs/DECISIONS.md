# Decisions

Non-obvious choices, a few lines each. Newest last.

**D1. Baseline before change (2026-11-17).** Ollama was installed but stopped;
started it on `127.0.0.1:11435` with `OLLAMA_NO_CLOUD=1` and ran the unmodified
legacy runner at `c8b172f`. The grounded IR path solved **1 of 18** dev
missions with qwen2.5:7b-instruct on the RTX 5050 (15 failed, 2 blocked).
13 of 14 file missions failed IR admission with malformed nested trees, which
supports moving the model to a flat surface language. The previously published
7/18 came from the older TypeScript path. Result:
`evaluation/results/2026-11-17-c8b172f-legacy-baseline/result.json`.

**D2. Vitest on Windows.** Running Vitest from Git Bash fails every file at
collection (`/c/...` vs `C:/...` module identity). Use PowerShell or CI.

**D3. node:sqlite over better-sqlite3.** Built into Node 24, no native build on
Windows, WAL works, 20k inserts in ~14 ms. It prints one ExperimentalWarning.

**D4. Ajv is out of core.** Ajv compiles with `new Function`, which a strict CSP
forbids. core/ uses a ~200-line validator for exactly the vocabulary
forge-ir/v1 already restricted itself to (`core/contracts/json-schema.ts`).
Zod runs with `z.config({ jitless: true })` for the same reason.

**D5. Synchronous SHA-256 in core.** Approval binds to hashes that must be
identical in Node and the browser worker; Web Crypto is async-only, so core/
carries a small SHA-256 (`core/hash.ts`), tested against Node's crypto.

**D6. A linear-time regex engine.** Recipes may only use `core/recipe/regex.ts`
(Pike VM, no backreferences or lookaround), so `(a+)+$` cannot stall a tool.
Lazy quantifiers and named groups are supported because extraction tasks
need them.

**D7. Recipe execution vs IR.** The recipe evaluator (`core/recipe/engine.ts`)
executes tools: it is fast (hash joins, hash grouping), records lineage, and
enforces a row-step budget. Each recipe also lowers to forge-ir/v1, whose hash
(with the recipe and compiler version) is what approval binds. The IR reference
evaluator and the TypeScript emitted from the IR are differential checks on
fuzz inputs. The IR keeps its historical 1,000-row limits; it is a verifier,
not the production executor.

**D8. Arithmetic reads text as numbers; ordering does not.** CSV cells stay
text so "9.50" survives a round trip. `+ - * /` read numeric text as numbers.
Comparisons with a number on one side do the same. Sorting a text column is
by code point, so sorting amounts needs `num(amount)`; a property check flags a
sort over all-numeric text so repair can suggest it. Division by zero gives
nothing (null), not an error.

**D9. The legacy runtime is not carried forward.** The sealed holdout was
written for the legacy ProductRuntime (connector writes, scheduler ticks,
program state). Keeping that runtime alive in main contradicts the rebuild.
It remains runnable from the `legacy-v0` tag. At the final freeze, the new
architecture runs the holdout missions it can represent through a new adapter,
and the report states exactly which missions and predicates were not run and
why. The adapter classifies missions generically from their resource handlers,
never by ID or wording.

**D10. Translation validation by emitting TypeScript, not by lowering to
forge-ir/v1.** The brief asked recipes to lower to the IR and approval to bind
the IR hash. Lowering needs IR scalars with recipe semantics (lenient number
reading, null-propagating arithmetic, the linear regex engine) and type-checker
support for each; that work would have measured the IR more than the product.
Instead `core/recipe/emit-ts.ts` emits plain TypeScript that shares only value
semantics with the interpreter, `server/verify.ts` compiles it with `tsc` and
requires byte-identical outputs on real data, variants and fuzz, and the same
emitter powers eject. Approval binds `sha256(canonical recipe + "forge-recipe/1")`.
forge-ir/v1 stays in `core/ir`, executable, with its 39 evaluator tests.

**D11. Host repairs are visible and only taken when exactly one fix fits.**
Two exist: aligning a JSON output's shape with the separate intent reading when
the final columns admit only one reading, and adding `by: [col]` to a summarize
that dropped a column the output names. Each emits a "Host repair" check on the
draft. Measured on the dev set: summarize-without-by was the commonest
unrepaired failure; the model copied its own draft despite a precise hint.

**D12. Port 3110.** 3108 belongs to the owner's running legacy container.

**D13. No model means local mode with recordings, not showcase.** A fresh
clone without Ollama starts the full local app: recorded builds, the tour,
installed tools and the Safety Lab all work, and a banner explains how to turn
on live generation. Showcase mode (`FORGE_MODE=showcase`) is for static/
serverless hosting and is also tested end to end.

**D14. Phone e2e uses a 390×844 viewport without touch emulation.**
Playwright's `isMobile` hit-testing reported a table cell over a visible,
enabled button inside a scroll container; the layout itself is correct.

**D15. Tapes are whatever the model did.** Sample tapes are recorded live by
`npm run tapes:record` and kept as recorded, including a genuine failure
(`tickets-2`) and low-agreement builds. The tour's tape was re-recorded after
D11 because the earlier recording failed; the tour text derives its numbers
from the tape.

**D16. Holdout: capture before score.** The sealed corpus was written for the
legacy runtime (connector writes, scheduler ticks, installed programs). The
FORGE 2 runner (`evaluation/holdout-capture.ts`) was written from `schema.json`
and `PROTOCOL.md` only, frozen with the source (`evaluation/results/
holdout-freeze.json`, tag `holdout-freeze`), and captures every mission's
behavior before the oracle is opened. The scorer was written after unsealing,
to the oracle's field names; product source did not change between freeze and
run. Predicates FORGE 2 cannot represent are reported per mission as not
applicable.

**D17. MCP names use underscores** (`forge_build`, `total_sales_by_item_a1b2`):
some clients reject dots; the four-character id suffix keeps names unique.

**D18. Approval can only narrow.** The approve route re-derives grants from
the recipe and accepts scope narrowing (any file → exact file or watched
folder) but never adds or widens a grant.

**D19. Validation discipline.** After the first validation run (27b8ed7), no
change was made in response to a validation failure. Later changes came from
dev-set runs and sample-tape recordings; each validation result names its
commit.

**D20. One fix informed by validation analysis, disclosed.** Reading the
first validation run's failures (after the run, per D19) exposed a bug in the
CSV read-back property: an empty cell written for a null was counted as a
mismatch, rejecting correct left joins. The check contradicted the engine's
own encoding, so it was fixed with a test (`tests/core/readback.test.ts`).
Validation runs after this commit are therefore not fully blind to that one
failure; the first run (27b8ed7) remains the clean number. Other weaknesses
the analysis found (a numeric-sort lint firing on unrequested sorts, a
column-list cue false positive, two routing misses) were left as they are.

**D21. Connectors are data sources and sinks, never code.** A connector read
fills an input slot (bound by FORGE, not the model, via `inputs[].source`); a
connector write is an `action` output that proposes one call per row. Recipes
stay pure and total. Authority lives only in the broker: a call grant names
one operation, a schema check and a per-run cap apply, and the effect key
includes the arguments. This replaces the brief's "FORGE can't do this yet"
for every connected service, and keeps it for everything else.

**D22. "Nothing leaves the machine" became "nothing leaves unless you connect
a service that lives elsewhere".** The owner asked for real connectors
(Gmail, Calendar, Slack, MCP, HTTP). They go through `connectorFetch`: HTTPS
only, only to the hosts the enabled connector declares, redirects refused,
counted per connector on the Connectors page. Generated recipes still cannot
reach it. The local connectors (notifications, mail folder, `.ics` calendar)
keep the original promise and are the defaults.

**D23. Monitors: `unseen` plus a proposed schedule.** "Tell me once…" and "only
new…" compile to an `unseen` step whose memory the broker advances only after
every call in that run succeeded. A schedule is parsed by rule from the
request and applied at approval unless the person turns it off. A host repair
drops `unseen` when the request has no once/new wording, so drafts can't add
hidden state.

**D24. Host repairs for actions.** Drafts from a 7B model write action
arguments as prose ("Low moisture") or templates ("Plant {name}"), restate the
action as a trailing derive step, and add files nobody asked for. FORGE
repairs these deterministically (quote prose, `{col}` to `concat()`, drop the
pseudo-step, drop unrequested files from acting tools) before checks run, so
the English, the passport and every property see the repaired program.

**D25. Clarification by rule.** The 7B intent call almost never proposes a
question. FORGE asks one when the request uses an evaluative word ("best",
"old", "important", "clean up") that no number, comparison or "into/without"
clause defines. On the 89 dev and validation requests the rule fires once,
on a request that defines the word, which led to adding "into/without" as
defining wording.

**D26. Test set 2, frozen before connectors existed.** 50 missions (files,
mail, calendar, monitors with scheduled ticks, installed-tool reuse and
extension, decisions) with hand-written expected values, frozen by hash at
`7376a5c` before any connector code. The baseline (connector data handed over
as files) is committed at `e37c40b`. Development used a separate unfrozen set
(`evaluation/dev2`) and the validation set, which is now treated as
development data. Test set 2 was written by the same author as the code; that
is disclosed wherever its number appears.

**D27. The host repairs drafts; it never guesses.** A 7B model gets the idea
right far more often than the spelling. When a draft has exactly one possible
reading that the language refuses, FORGE rewrites it, says so in the build
log, and checks and shows the rewritten program. The request's own words may
decide between readings (which time is subtracted from which, what a quoted
message says). A repair may not depend on a mission, a file name or a phrase
from a test.

**D28. Idioms from other languages are translated.** Reading test set 3's
failures showed drafts written as SQL or pandas: `date_trunc`, `split(x)[1]`,
`row_number()`, `in (select …)`. Each has one exact equivalent, so
`src/core/synth/idioms.ts` translates it before the other repairs. This was
done after the published run, so it can't be credited to that score.

**D29. The first run is the headline, for good.** Test set 3 was run once at
`99e1652` before any failure was read. Later runs on it appear beside that
number, labelled, and never replace it.

**D30. The samples are checked, not just recorded.** The 27 sample builds on
the new version all reached review, but comparing them with separately computed
answers showed several wrong results: a search that missed "URGENT", a date
applied to only one of two choices, a path that swallowed half the message,
INFO lines in a list of warnings, two rows for one person, and a missing sort.
Each cause was general and is now a repair. One sample had no answer to show,
because everyone in its data had a phone number, so two people lost theirs.
After each round of repairs every sample was recorded again on that version,
four times in all, so the samples show FORGE on requests it was tuned on.
The test sets, not the samples, measure how often it is right.

**D31. Teach by example uses no model.** A chat model can already write a
script from a description, and it will sound equally certain when the script is
wrong. Showing a finished report is different: the report itself can be
checked. So the rule is found by search, and it is only offered if the real
engine gives the whole report back, cell for cell. This also means it costs
nothing, runs in the browser and gives the same answer every time.

**D32. A figure nobody mentioned is shown, not trusted.** On practice tasks,
most of the confident mistakes leaned on a number that was in neither the files
nor the sentence, such as `kwh < 12.25` standing in for "half the average". The
cost of a rule didn't separate those from good ones. Such a rule is now marked
"check" and the figure is named, even when it turns out to be right.

**D33. Practice sets are for practice.** Teach was built against sixteen sets
of made-up tasks. Each was run once before it was worked on, and those first
runs are published together with the final test. The rates after tuning are not
results and aren't quoted as such.
