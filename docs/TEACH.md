# Teach by example

Most people can't describe a report exactly, but they can show one. Give FORGE
last month's raw files and the report someone made from them, with a sentence
about it if you like. FORGE works out the rule that turns one into the other
and makes next month's report with it.

No model is involved. The rule is found by search, and a rule is only offered
if running it on your files gives your report back, cell for cell. That is the
difference from asking a chat assistant: nothing is guessed at run time, the
same file always gives the same report, and the program can be read in plain
English before it is used.

Everything runs in a browser worker. Your files are not uploaded.

## What happens

1. **Read.** CSV, TSV, Excel, JSON and plain text. Dates written day first,
   money signs and thousands separators are understood.
2. **Search.** FORGE combines the files in every sensible way (joined, stacked,
   grouped, split into items). For each one it looks for which rows were kept,
   how they were grouped and ordered, and what each column was worked out from.
3. **Check.** Every candidate runs on the real engine and must reproduce the
   report. Anything that doesn't is thrown away.
4. **Rank.** Simpler rules come first. The sentence counts for or against a
   rule: its numbers, the columns and values it names, "over 50" against "50 or
   more", "most first".
5. **Ask.** One month rarely settles everything. Was an order left out because
   it was small, or because it was unpaid? FORGE finds a row on which the
   surviving rules disagree and asks what the report should say. Each answer
   becomes part of the example.
6. **Use.** Run the rule on the next file, or download it as one HTML file that
   works offline.

## What it catches

- **A slip in the old report.** If one cell stops an otherwise simple rule from
  fitting, FORGE points at the cell and says what it should be.
- **A file that has changed.** When a later file has a renamed column, text
  where there were numbers, or a status it has never seen, FORGE says so before
  it makes the report.

## What it can't do

- It can't learn what the example and the sentence don't show. If the rule
  depends on something only you know, and no question reaches it, the result
  can be wrong.
- It doesn't correct judgement, such as free-text notes or figures typed in by
  hand.
- It says "not sure" when the only rule it finds is a far-fetched one. Read the
  rule before relying on it.

## Where it lives

`src/core/teach/`: `learn.ts` (the search), `rows.ts` (which rows, in what
order), `filters.ts` (conditions), `formulas.ts` (columns), `features.ts` (ways
of reading a column), `hint.ts` (the sentence), `ask.ts` and `session.ts`
(questions), `mistakes.ts` (slips), `guard.ts` (changed files).

How often it is right: [evaluation](EVALUATION.md#teach-by-example).
