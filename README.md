# FORGE

**AI assistants can only use the tools they've been given. FORGE builds the
missing tool while you watch, and nothing runs until you approve it.**

![A tool being forged: drafts written and tested, the winning recipe with real rows, the permission passport](docs/images/forge-floor.gif)

You describe a result in plain language and hand FORGE a file. A free model
on your own computer writes several small programs, called recipes. FORGE runs
every one against your data and against tricky variants of it, keeps the
behavior most drafts agree on, and asks you when two readings genuinely differ.
It shows exactly what the winner does to your rows and exactly what it may
touch. When you approve it, it becomes a tool that any MCP assistant (Claude
Code, Claude Desktop, Cursor) can call. Tools can also read from and act on
connected services: your mail, your calendar, Slack, any MCP server. They
watch for new items on a schedule. Every call still goes through a permission
naming that exact operation. Nothing is paid, and with the local connectors
nothing leaves the machine.

## Quickstart

```bash
git clone -b forge-2 https://github.com/youssef061204/FORGE && cd FORGE
npm install
npm run forge        # checks your setup, starts http://127.0.0.1:3110, opens the browser
```

No model? It still starts: the tour, recorded builds, the Safety Lab and
in-browser tool runs all work. To forge live, install
[Ollama](https://ollama.com), download a model yourself
(`ollama pull qwen2.5:7b-instruct`), and start it on this computer only:

```powershell
$env:OLLAMA_HOST = "127.0.0.1:11435"; $env:OLLAMA_NO_CLOUD = "1"; ollama serve
```

`npm run doctor` diagnoses anything that's missing. Docker:
`docker compose up --build -d`.

Connect an assistant: `claude mcp add --transport http forge http://127.0.0.1:3110/api/mcp`
(other clients on the Assistants page).

## Teach by example

Have a report you make by hand every month? Give FORGE last month's files and
the report you made from them. It works out the rule by itself and makes the
next one. [Try it in your browser](https://forge-showcase-pi.vercel.app/teach).

- **No AI model.** The rule is found by search, and it is only offered if it
  gives your whole report back, cell for cell.
- **It asks instead of assuming.** When two rules both fit, FORGE shows a row on
  which they'd differ and asks what your report should say.
- **It says what it isn't sure of.** If the rule needs a figure you never
  mentioned, FORGE names that figure and asks you to check it.
- **It finds slips.** If one cell stops a simple rule from fitting, FORGE points
  to the cell.
- **Your files stay with you.** Everything runs in the browser, and the finished
  tool downloads as one HTML file that works offline.

On kinds of report it was trying for the first time, it got 599 of 738 second
files completely right (81%), with up to five questions each. The tasks are made
up, and FORGE was improved between sets
([details](docs/EVALUATION.md#teach-by-example)).

[How it works and what it can't do](docs/TEACH.md).

## How it works

| | |
| --- | --- |
| ![Preview with lineage](docs/images/preview.png) | ![Permission passport](docs/images/passport.png) |
| The winning recipe, rendered in English from the program itself, with your real rows flowing through each step. Tap a result to light up the rows that produced it. | The passport says what the tool may do and what it can't. Press and hold to approve. Approval binds to the program's exact hash. |

1. **Understand.** FORGE profiles the file without a model, then one short
   model call restates the request and lists the capabilities it needs. A
   request that needs a service you haven't connected ends by naming it. It is
   never quietly turned into a saved file.
2. **Draft.** Five drafts stream in, in a recipe language a 7B model writes
   well: a flat list of `filter`, `derive`, `summarize`, `join`, `match`… with
   short expressions like `num(quantity) * num(price)`.
3. **Test.** Each draft runs on your data, on host-made variants (empty,
   one row, doubled, shuffled, blank cells, punctuation, negative numbers) and
   on seeded random samples, and against properties chosen from its shape.
4. **Choose.** Drafts with identical behavior are grouped. A clear majority
   wins ("3 of 4 drafts agree"). A close split becomes the smallest example
   where they differ and the question *"which did you mean?"*.
5. **Preview, approve, install.** You see the result, fix it by example if
   it's wrong, and approve. The tool appears in every connected assistant's
   tool list at once, and disappears when you revoke it.

## Connectors

| | reads | acts |
| --- | --- | --- |
| Notifications (this computer) | history | show a notification |
| Mail folder (`.eml`, Maildir, `.mbox`) | messages | save drafts (never sends) |
| Calendar file (`.ics`) | events | create, change events |
| Slack / Discord webhook | | post to one channel |
| HTTP JSON source | rows | |
| Any MCP server | read-only tools | its other tools |
| Gmail, Google Calendar (your own OAuth client) | messages, events | drafts, optional send; create, change events |

A recipe never calls a service. It proposes one call per row, and the broker
makes a call only when the approved permission names that operation, the
arguments fit the operation's schema, the run stays under its call allowance,
and the same event hasn't already made that call. "Tell me once when…"
compiles to an `unseen` step whose memory advances only after the calls went
through. [More](docs/CONNECTORS.md).

More: [architecture](docs/ARCHITECTURE.md) · [the recipe language](docs/RECIPES.md)
· [connectors](docs/CONNECTORS.md) · [security](docs/SECURITY.md) · [evaluation](docs/EVALUATION.md) ·
[decisions](docs/DECISIONS.md).

## Scorecard

<!-- numbers:start (generated by scripts/readme-numbers.ts; do not edit by hand) -->
| Set | Result | 95% interval | Median time to preview | Source |
| --- | --- | --- | --- | --- |
| **Test set 3** (200, frozen first; one run before any failure was read) | **121 of 200 (60.5%)** | 53.6%–67% | 8.3 s | `evaluation/results/2026-12-26-99e1652-test3-product/test3.json` |
| Test set 3, the version before | 82 of 200 (41%) | 34.4%–47.9% | 5.0 s | `evaluation/results/2026-12-26-a95a613-test3-baseline/test3.json` |
| Test set 3, rerun after its failures were read and fixed (a ceiling) | 155 of 200 (77.5%) | 71.2%–82.7% | 5.0 s | `evaluation/results/2026-12-26-d1d21ce-test3-product/test3.json` |
| Test set 2 (50, frozen before connectors; end to end) | **28 of 50 (56%)** | 42.3%–68.8% | 5.5 s | `evaluation/results/2026-11-17-792a22c-test2-product/test2.json` |
| Test set 2, before connectors | 20 of 50 (40%) | 27.6%–53.8% | 4.5 s | `evaluation/results/2026-11-17-e37c40b-test2-files/test2.json` |
| Validation (71, rerun) | **58 of 71 (81.7%)** | 71.2%–89% | 5.9 s | `evaluation/results/2026-11-17-4c14e0c/validation.json` |
| Development (18) | 17 of 18 (94.4%) | 74.2%–99% | 6.0 s | `evaluation/results/2026-11-17-eb13a9c/dev.json` |
| Development, before FORGE 2 | 1 of 18 | — | 57.7 s per mission | `evaluation/results/2026-11-17-c8b172f-legacy-baseline/result.json` |
| Sealed holdout (one run) | 17 of 100 (17%); 17 of 58 within scope | 10.9%–25.5% | 18.1 s | `evaluation/results/2026-11-17-354d463-holdout/holdout.json` |

Test set 3 detail, first run: 20 of 20 connect/clarify/unsupported decisions correct; 51 results passed every check and were still wrong (50 before, 33 in the rerun); by category transform 29/50, calendar 17/35, file 13/25, monitor 20/30, connector 11/25, installed 11/15, decision 20/20. Written by the same author as the code.
Test set 2 detail: 6 of 10 connect/clarify/unsupported decisions correct; 6 verified-but-wrong; by category files 13/18, mail 5/6, calendar 0/6, monitor 1/5, installed 3/5, connect 2/4, clarify 2/3, unsupported 2/3. Written by the same author as the code, frozen by hash before connectors existed.
Validation detail: 8 of 10 connect/clarify/unsupported decisions correct; 7 verified-but-wrong results; p95 time to preview 11.0 s. Model qwen2.5:7b-instruct on NVIDIA GeForce RTX 5050 Laptop GPU (8 GB), commit 4c14e0c.
<!-- numbers:end -->

Every number above is read from a committed result file and comes with the
command that reproduces it (`npx tsx evaluation/runner.ts --corpus=validation`).
The validation set was frozen by hash before its first run and never used for
prompts, examples or tuning. The development set was iterated on, so read it as
a ceiling. Failures are kept, with their tapes, and replay on the Scorecard
page.

Quote test set 3's first run: 200 requests frozen before the work they measure,
run once before anyone read a failure. A quarter of its results passed every
check and were still wrong, because drafts from one model share its habits.
That is why you see real rows before you approve anything
([what failed and why](docs/EVALUATION.md#test-set-3-200-requests)).

The sealed holdout was written for the earlier runtime and run once, before
FORGE 2 had connectors, schedules or reuse of installed tools. 42 of its 100
missions need those and count as failures; on the other 58 it solved 17
([details](docs/EVALUATION.md#sealed-holdout)).

## Security in brief

- Recipes can't name a file, a socket or a process, so a tool **cannot loop
  forever, reach the network or read anything you didn't hand it**. No
  model-written code runs.
- Only a person approves, in FORGE's UI; no MCP call can. Approval binds to
  the exact program; versions never inherit permissions.
- A broker checks every run: active tool, unaltered program, each input
  against a read grant, each output against a write grant by name and size.
  Repeated events never write twice. Every refusal leaves a receipt.
- One door out on the server: loopback, plus only the declared hosts of
  connectors you enable, over HTTPS, counted per connector. `connect-src
  'self'` in the browser, no telemetry, no automatic model downloads.
- Connector calls need a grant naming the exact operation, fit its schema,
  stay under a per-run cap (over it, none are made), and never repeat for the
  same event.
- The Safety Lab fires fourteen real attacks at a scratch FORGE; all are
  stopped, and each is an automated test.

## Earlier research

The previous generation (a household simulator, a city simulator, Google
connectors, AWS adapters and a TypeScript-generating pipeline) is preserved at
the [`legacy-v0`](https://github.com/youssef061204/FORGE/tree/legacy-v0) tag.
Its best measured result on the 18-mission development set was 7 of 18
(older TypeScript path, October 2026). Its newer IR path, rerun unmodified
before this overhaul, solved 1 of 18 with the same model and GPU.

## License

See [LICENSE](LICENSE).
