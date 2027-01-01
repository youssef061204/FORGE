/// <reference lib="webworker" />
/**
 * Holds one lesson. The search is slow enough to freeze a page, so it lives
 * here; files stay in this tab (CSP connect-src 'self').
 */
import { slotName } from "@/core/synth/crucible";
import type { Table } from "@/core/table";
import { learned, makeReport, type Learned, type Made, type Trust } from "@/core/teach";
import type { Opened } from "@/core/teach/files";
import { checkNewFile, type Note } from "@/core/teach/guard";
import { readReport, type TeachInput } from "@/core/teach/learn";
import { findMistake } from "@/core/teach/mistakes";
import { speak, type Spoken } from "@/core/teach/say";
import { answer, begin, type Answer, type Session } from "@/core/teach/session";
import type { Json } from "@/core/table";

export type Ask =
  | { do: "learn"; files: Opened[]; report: Opened; hint: string; now: string }
  | { do: "answer"; answer: Answer }
  | { do: "mistake"; files: Opened[]; report: Opened; hint: string; now: string; than?: number }
  | { do: "run"; files: { slot: string; file: Opened }[]; now: string };
export type Slip = { row: number; column: string; says: Json; gives: Json; line: Record<string, Json>; columns: string[] };
export type State = { slots: { slot: string; name: string }[]; learned?: Learned; cost?: number; question?: Spoken; /** the first answer, to edit when none is right */ draft?: Table; asked: number; lines: number };
export type Told = { id: number } & ({ kind: "state"; state: State } | { kind: "mistake"; slip?: Slip } | { kind: "made"; made?: Made; notes: Note[]; error?: string } | { kind: "progress"; done: number; all: number } | { kind: "error"; error: string });

const post = (m: Told) => (self as unknown as Worker).postMessage(m);
let session: Session | undefined;
let slots: State["slots"] = [];

function state(s: Session): State {
  const q = s.question;
  return {
    slots,
    learned: learned(s),
    cost: s.lessons[0]?.cost,
    asked: s.asked,
    lines: readReport(s.report).table.rows.length,
    ...(q ? { question: speak(q, s.grown.inputs.find((i) => i.slot === q.slot)?.table), draft: { columns: q.options[0].columns, rows: q.options[0].rows } } : {}),
  };
}

self.onmessage = (m: MessageEvent<Ask & { id: number }>) => {
  const { id, ...job } = m.data;
  try {
    const inputsOf = (files: Opened[]): TeachInput[] => {
      const taken = new Set<string>();
      return files.map((f) => ({ slot: slotName(f.name, taken), format: f.format, table: f.table }));
    };
    if (job.do === "learn") {
      const inputs = inputsOf(job.files);
      slots = inputs.map((i, k) => ({ slot: i.slot, name: job.files[k].name }));
      session = begin(inputs, { name: job.report.name, format: job.report.format, text: job.report.text }, { hint: job.hint.trim() || undefined, now: job.now });
      post({ id, kind: "state", state: state(session) });
    } else if (job.do === "mistake") {
      // Runs in a worker of its own, so questions can be answered meanwhile.
      const report = { name: job.report.name, format: job.report.format, text: job.report.text };
      const slip = findMistake(inputsOf(job.files), report, { hint: job.hint.trim() || undefined, now: job.now, than: job.than, onProgress: (done, all) => post({ id, kind: "progress", done, all }) });
      post({ id, kind: "mistake", ...(slip ? { slip: { row: slip.row, column: slip.column, says: slip.says, gives: slip.gives, line: slip.line, columns: readReport(report).table.columns } } : {}) });
    } else if (!session) throw new Error("There is no lesson yet.");
    else if (job.do === "answer") {
      session = answer(session, job.answer);
      post({ id, kind: "state", state: state(session) });
    } else {
      const l = learned(session)!;
      const fresh = job.files.map((f) => ({ slot: f.slot, table: f.file.table }));
      const notes = checkNewFile(l.facts, fresh);
      try {
        post({ id, kind: "made", notes, made: makeReport(l.recipe, fresh, job.now) });
      } catch (e) {
        post({ id, kind: "made", notes, error: (e as Error).message });
      }
    }
  } catch (e) {
    post({ id, kind: "error", error: e instanceof Error ? e.message : String(e) });
  }
};
export type { Answer, Learned, Made, Note, Opened, Spoken, Trust };
