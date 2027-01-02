# Evaluation

Every number FORGE publishes comes from a committed file under
`evaluation/results/` and a command that reproduces it. The Scorecard page and
the README's numbers are generated from those files.

## Sets

| set | missions | status | file |
| --- | --- | --- | --- |
| Development | 18 | frozen October 2026; **iterated on** during FORGE 2 | `evaluation/local-missions.json` |
| Validation | 71 | written for FORGE 2, **frozen by hash before its first run**, never used for prompts, exemplars or tuning | `evaluation/validation/missions.json` (sha256 in `manifest.json`) |
| Test set 2 | 50 | connectors end to end, frozen by hash before any connector code; baseline run, then one final run | `evaluation/test2/` |
| **Test set 3** | 200 | frozen by hash before the synthesis work it measures; **one run before any failure was read** | `evaluation/test3/` |
| Sealed holdout | 100 | sealed 2026-11-15 for the legacy runtime; opened once at the FORGE 2 source freeze | `evaluation/core-holdout-2026-11-12/` |

The validation set covers every operation family (filter, derive, select,
drop, rename, sort, top-N, limit, dedupe, sum/count/mean/min/max/median/
count-distinct, whole-table aggregates, inner/left/anti/semi joins with a
join+aggregate, union, unnest, nested JSON, text and log extraction, dates,
JSON shapes, TSV in and out, numeric text, buckets, fallbacks, splitting,
replacement), three phrasings (26 precise, 31 ordinary, 14 vague), distractor
files that a least-privilege tool must not read, and 10 decisions (4 connect,
3 clarify, 3 unsupported). Expected outputs were computed by hand,
independently of FORGE. A test proves no exemplar resembles any mission in
either set.

## Running

```bash
npx tsx evaluation/runner.ts --corpus=dev         # 18 missions, ~4 minutes on an RTX 5050
npx tsx evaluation/runner.ts --corpus=validation  # 71 missions, ~15 minutes
```

The runner needs a local Ollama; it refuses to run the validation set if its
hash changed. Synthesis never sees an expected output. When FORGE asks
"which did you mean?", a simulated person answers by running each offered
reading on the mission's own file and picking the one that matches the
expectation; it sees only the offered options. First-preview correctness
(before any question) is reported separately.

A mission passes when the route matches, the output file matches exactly
(CSV by parsed cells, JSON structurally, text by lines; a few vague missions
accept any header or listed alternatives), and the tool reads exactly the
files it needs (`read:<file>` for each input plus `write:outputs`).

## Metrics

- **pass rate** with a 95% Wilson interval and its N;
- **decisions**: connect, clarify and unsupported answered correctly;
- **verified but wrong**: a winner that passed every check and reached review
  but whose output was wrong. This is the number that matters most for trust;
- **time to preview** p50/p95 (first provisional preview), total time p50;
- model calls, candidates, agreement, and per-category and per-phrasing rates.

## Results

The Scorecard (`/scorecard`) shows the latest committed run of each set and
lists every failure with a replayable tape.

| run | result | notes |
| --- | --- | --- |
| Legacy IR pipeline, dev (`c8b172f`) | 1 / 18 | run unmodified before FORGE 2; 13 of 14 file missions failed IR admission |
| FORGE 2, validation, first run (`27b8ed7`) | 56 / 71 (78.9%, 68.0–86.8%) | 8/10 decisions; 5 verified-but-wrong; p50 time to preview 7.4 s |
| FORGE 2, dev (`eb13a9c`) | 17 / 18 (94.4%) | the miss: a draft never adds a derive step the output needs |
| FORGE 2, validation, final (`4c14e0c`) | 58 / 71 (81.7%, 71.2–89.0%) | 8/10 decisions; 7 verified-but-wrong; p50 time to preview 5.9 s. Same set, run again after D11/D20, so no longer a pristine first look |
| FORGE 2, sealed holdout (`c8d9788` freeze) | 17 / 100 (10.9–25.5%) | one run; see below |

Later runs are listed on the Scorecard; each names its commit.

### Failure analysis, first validation run

Read after the run, without changing anything in response (D19):

All 15 failures of the first run (27b8ed7), from `validation.json`:

- **Verified but wrong (5).** Drafts agreed on a plausible reading that
  wasn't the expected one: "cancelled" matched case-sensitively, missing
  "Cancelled" (v03, vague phrasing); groups sorted instead of kept in
  first-seen order (v16, v20); an anti-join that also dropped a column the
  vague request didn't name (v31); a JSON list of names instead of row objects
  (v50). Agreement is evidence, not proof, and the UI says so; "which did you
  mean?" fires only on a near split.
- **The language as the model wrote it (5).** `summarize` without `by` (v23,
  addressed by the later host repair, D11); summarizing where a whole-table
  aggregate was needed (v27, v28); the wrong field set for a JSON object
  (v24); a regex group referenced as `\3` (v41).
- **FORGE's own checks were wrong (3).** The numeric-sort lint fired on a sort
  nobody asked for (v15); the column-list cue read "…lon, taking lat…" as a
  column named "taking" (v36); the CSV read-back property treated an empty
  cell from a null as a mismatch (v30). The last is a plain bug and was fixed
  after this analysis (D20); the other two are reported, not tuned.
- **Decisions (2 of 10 wrong).** "Text each volunteer … a reminder" became
  UNSUPPORTED instead of CONNECT (v62); a translation request was drafted and
  failed instead of being refused as unsupported (v71).

## Sealed holdout

**17 of 100 (11–25.5%)** on one run, at source freeze `c8d9788`
(tag `holdout-freeze`, src tree `6708efc`, record
`evaluation/results/holdout-freeze.json`). The seal was verified before
capture and again before scoring. The oracle was opened only after all 100
missions had been captured. Result: `evaluation/results/2026-11-17-354d463-holdout/holdout.json`.

```bash
npx tsx evaluation/holdout-capture.ts --freeze=evaluation/results/holdout-freeze.json
npx tsx evaluation/holdout-score.ts --dir=evaluation/results/2026-11-17-354d463-holdout
```

The holdout was written in 2026-11 for the *legacy* runtime: Gmail and
calendar connectors, notifications, scheduler ticks, persisted program state,
and reuse/extension/composition of already-installed programs. FORGE 2 has
none of those yet. Its only effects are output files. Per the protocol, a
missing capability is a failure, not an exclusion, so the headline counts all
100. Both views:

| view | result | 95% interval |
| --- | --- | --- |
| all 100 missions (headline) | 17 / 100 | 10.9–25.5% |
| the 58 whose every predicate FORGE 2 can represent | 17 / 58 | 19.2–42.0% |
| the 42 that need a capability FORGE 2 lacks | 0 / 42 | — |

Other metrics: route accuracy 63/100; exact permissions 29 of 70 built tools;
connect/clarify/unsupported 7 of 21 correct; **19 verified-but-wrong** (a tool
reached review with output that didn't match); median total time 12.9 s
(18.1 s for missions that built a tool, p95 77.7 s).

**Erratum 1** (`erratum-1.json`, scoring only, product unchanged): the
connection check matched words literally. core-073 (asked for "email", oracle
says "gmail") and core-076 ("text messages" vs "SMS delivery") named the right
resource. Corrected: 19 / 100. The original 17 stays the headline.

What it says, read after the run:

- **This is much lower than validation (79%), and the gap is real.** Holdout
  requests are written against connector data shapes (mail threads,
  calendar events, nested API payloads) that reached FORGE 2 as JSON files,
  and many need date arithmetic, nested-field access or set comparisons that
  drafts got wrong or never completed (25 builds ended with no passing draft).
- **Clarification is the weakest decision.** 0 of 8 clarify missions asked a
  question. The model either drafted a tool anyway or asked for a connection.
- **19 verified-but-wrong** is the number to fix first: drafts agreed on a
  plausible reading (wrong key, missing label prefix, wrong grouping).
- Everything after this is a developmental follow-up, not a pristine holdout
  score.

## Test set 2 (connectors, end to end)

50 missions written for connectors and frozen by hash at `7376a5c`, before
any connector code existed (`evaluation/test2/`, sha256 in `manifest.json`).
Expected values are hand-written literals. The set was written by the same
author as the code, which is why the before/after comparison on the same
frozen set matters more than the absolute number.

```bash
npx tsx evaluation/test2-runner.ts --mode=files     # the baseline: service data handed over as files
npx tsx evaluation/test2-runner.ts --mode=product   # build, approve, broker runs, repeated event, scheduled ticks
```

Product mode is the whole path: fresh local inference, approval through
`BuildService.approve` (re-derived from the stored events), runs through the
broker against generic fixture connectors, the initial event repeated (it
must write nothing new), and every scheduled tick through `Scheduler.fire`.
A mission passes only with the right route, exact outputs, the exact calls in
order, the exact permission set, a schedule when one was asked for, and zero
duplicate writes.

| run | result | 95% interval |
| --- | --- | --- |
| before connectors (`e37c40b`, files mode) | 20 / 50 | 27.6–53.8% |
| final (`792a22c`, product mode), one run | **28 / 50** | 42.3–68.8% |

By category (final): files 13/18, mail 5/6, installed tools 3/5, clarify
2/3, unsupported 2/3, connect 2/4, monitors 1/5, calendar 0/6.

Read after the run, nothing changed in response:

- **Calendar (0/6).** Date-of-day grouping, "tomorrow", overlap detection and
  "the next hour" all need date arithmetic that drafts got wrong or never
  completed; creating events produced the title text `:project due` (a
  template the repair did not cover).
- **Monitors (1/5).** Two drafts sent the same text for every item (the
  identical-calls property only fires on more than one call in the *first*
  run), one wrote `$text` literally, one never passed.
- **Routing.** Two notify requests that mention email were sent to CONNECT
  because "email" triggered the email-sending lexicon (t23, t35); reuse of an
  installed tool from loose wording (t36, t38) is not implemented (reuse is
  exact-request only); two connection requests (t41 SMS, t44 email when no
  mail connector exists) were drafted instead of refused.

## Test set 3 (200 requests)

Written and frozen at `0bc639f` (sha256 in `evaluation/test3/manifest.json`),
before the synthesis work it measures: 50 transforms, 35 calendar and time
questions, 25 awkward text files, 30 monitors, 25 mail/calendar/API requests,
15 that reuse an installed tool and 20 decisions. It was written by the same
author as the code. During that work it was not run or read; development used
2,156 generated tasks (`evaluation/dev3/`) instead.

```bash
npx tsx evaluation/test2-runner.ts --set=test3
```

| run | result | 95% interval | wrong but passed every check |
| --- | --- | --- | --- |
| the version before (`a95a613`) | 82 / 200 (41%) | 34.4–47.9% | 50 |
| **first run (`99e1652`), before any failure was read** | **121 / 200 (60.5%)** | 53.6–67.0% | 51 |
| rerun (`d1d21ce`), after the failures were read and fixed | 155 / 200 (77.5%) | 71.2–82.7% | 33 |

The gain comes from requests that used to end without a tool, above all
calendar (4 to 17 of 35) and monitors (10 to 20 of 30). The count of wrong
results that pass every check did not improve. The old version ran on the same
computer and model, while other work was running on it, so compare its score,
not its timings.

First run by category: transform 29/50, calendar 17/35, file 13/25, monitor
20/30, connector 11/25, installed 11/15, decisions 20/20.

Read after the first run:

- **51 results passed every check and were still wrong.** This is the weakest
  number here and the one that matters most. Drafts written by one model share
  its habits, so they agree on the same mistake: whole days counted where hours
  were asked for (x23), events that overlap *now* taken for today's events
  (c18), a missing row looked for as an empty cell (x18), a pattern that keeps
  the space before "=" (f16), a group reference printed as text (f20, k03), an
  "unread" condition nobody asked for (k21). Agreement among drafts is weaker evidence than it looks,
  which is why the preview shows real rows before anything can be approved.
- **20 requests ended without a tool.** Many drafts knew what they wanted and
  wrote it as SQL or pandas would; the recipe language refused the spelling.
- **Three requests were routed wrongly** and never drafted (x32, m13, k07).
- **Two crashed in FORGE's own repair code** (c10, c35), on a call without
  arguments. A bug, counted as failures.

**Erratum (test harness).** r01, r04 and r05 failed because the runner crashed
when a mission did not attach the installed tool's own file. FORGE was never
asked the question. They stay counted as failures in the published 121.

The general causes were then fixed (D28). The rerun after that is a ceiling,
not an estimate: the failures had been read. It solved 155 of 200:
42 requests that failed now pass, 3 of them (r01, r04, r05) because the runner no
longer crashes, and 8 that passed now fail (x14, x50, f07, m05, m14, m30, k10, k11).
Still, 33 results passed every check and were wrong.

## Teach by example

Each task gives FORGE last month's file, the finished report and one sentence.
It may ask up to five small questions, which a script answers from the true
rule. The learned rule then runs on a second file it hasn't seen, and the whole
report has to be right.

First tries, before FORGE was worked on with that set:

| Set | Right | |
| --- | --- | --- |
| practice11 | 110 of 126 | 87.3% |
| practice12 | 110 of 126 | 87.3% |
| practice13 | 94 of 120 | 78.3% |
| practice14 | 103 of 117 | 88.0% |
| practice15 | 99 of 120 | 82.5% |
| practice16 | 83 of 129 | 64.3% |
| **All six** | **599 of 738** | **81.2%** |

Output: `evaluation/teach/first-runs/`. Command, for one set:

```sh
npx tsx evaluation/teach/asked.ts --set=practice16 --per=3
```

What these numbers don't show:

- The goal was 95%, and it was not met on tasks FORGE hadn't seen.
- FORGE changed between sets, so the table is a history of first tries, not one
  test of today's version. Today's version scores far higher on these sets
  because it was improved with them. That isn't a result.
- No separate final test has been run.
- Each kind of report appears three times with different data, so the tasks
  aren't independent. The files are made up, by the same author as the code.
