"use client";
/**
 * Teach by example: last month's files and the finished report go in, the rule
 * that turns one into the other comes out. No model is involved, and nothing
 * leaves the tab.
 */
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { continental, openFile, openText, type Opened } from "@/core/teach/files";
import type { Shown } from "@/core/teach/say";
import type { Table } from "@/core/table";
import { TEACH_SAMPLES, type TeachSample } from "@/showcase/teach-samples";
import { Button, Eyebrow, Panel, Spinner, cell, cx } from "./primitives";
import { Lesson, offlinePage, save } from "./teach-client";
import type { Slip, State, Told } from "./teach.worker";

type Made = Extract<Told, { kind: "made" }>;
/** The right figure, written the way the wrong one was. */
const like = (x: Slip) => (typeof x.says === "string" && /\.\d\d$/.test(x.says) ? Number(x.gives).toFixed(2) : cell(x.gives));
const ACCEPT = ".csv,.tsv,.txt,.json,.log,.xlsx";
const read = (list: Iterable<File>) => Promise.all([...list].slice(0, 4).map(async (f) => openFile(f.name, new Uint8Array(await f.arrayBuffer()))));

export function Teach({ showcase }: { showcase: boolean }) {
  const router = useRouter();
  const [files, setFiles] = useState<Opened[]>([]);
  const [report, setReport] = useState<Opened>();
  const [hint, setHint] = useState("");
  const [sample, setSample] = useState<TeachSample>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [state, setState] = useState<State>();
  const [fresh, setFresh] = useState<Record<string, Opened>>({});
  const [made, setMade] = useState<Made>();
  const [slip, setSlip] = useState<Slip | "none">();
  const [started, setStarted] = useState("");
  const [looking, setLooking] = useState<number>();
  const lesson = useRef<Lesson>(undefined);
  const checker = useRef<Lesson>(undefined);
  const result = useRef<HTMLDivElement>(null);

  const forget = () => {
    lesson.current?.close();
    checker.current?.close();
    lesson.current = checker.current = undefined;
    setState(undefined);
    setMade(undefined);
    setSlip(undefined);
    setLooking(undefined);
    setFresh({});
    setError(undefined);
    setBusy(undefined);
  };
  useEffect(() => () => (lesson.current?.close(), checker.current?.close()), []);

  const learn = async (f = files, r = report, h = hint, s = sample) => {
    if (!f.length || !r) return;
    forget();
    setBusy("Looking for the rule");
    const now = s?.now ?? new Date().toISOString();
    setStarted(now);
    const mine = (lesson.current = new Lesson());
    try {
      const { state: next } = await mine.send({ do: "learn", files: f, report: r, hint: h, now }, "state");
      if (lesson.current !== mine) return;
      setState(next);
      setBusy(undefined);
      setTimeout(() => result.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
      // A report no plain rule explains may have a slip in it.
      if (next.learned?.trust !== "sure" && f.reduce((t, x) => t + x.table.rows.length, 0) < 3000) {
        const check = (checker.current = new Lesson());
        setLooking(0);
        const m = await check.send({ do: "mistake", files: f, report: r, hint: h, now, than: next.cost }, "mistake", (d, all) => checker.current === check && setLooking(d / all));
        if (checker.current !== check) return;
        setSlip(m.slip ?? "none");
        setLooking(undefined);
      }
    } catch (e) {
      if (lesson.current !== mine) return;
      setError((e as Error).message);
      setBusy(undefined);
      setLooking(undefined);
    }
  };

  const reply = async (answer: { option: number } | { table: Table } | "skip") => {
    setBusy("Checking what still fits");
    try {
      const { state: next } = await lesson.current!.send({ do: "answer", answer }, "state");
      setState(next);
      setMade(undefined);
      if (Object.keys(fresh).length) await run(fresh, next);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(undefined);
  };

  const run = async (chosen: Record<string, Opened>, s = state) => {
    setFresh(chosen);
    if (!s?.slots.every((x) => chosen[x.slot])) return setMade(undefined);
    setMade(await lesson.current!.send({ do: "run", files: s.slots.map((x) => ({ slot: x.slot, file: chosen[x.slot] })), now: sample?.later ?? new Date().toISOString() }, "made"));
  };

  const choose = (s: TeachSample) => {
    const f = s.files.map((x) => openText(x.name, x.text));
    const r = openText(s.report.name, s.report.text);
    setSample(s);
    setFiles(f);
    setReport(r);
    setHint(s.hint);
    void learn(f, r, s.hint, s);
  };
  const take = (f: () => Promise<void>) => void f().catch((e) => setError((e as Error).message));

  /** Puts the right figure in, and starts again. */
  const mend = (x: Slip) => {
    const rows = report!.table.rows.map((r, i) => (i === x.row ? { ...r, [x.column]: like(x) } : r));
    const c = report!.table.columns;
    const q = (v: unknown) => (/[",\n]/.test(cell(v as never)) ? `"${cell(v as never).replaceAll('"', '""')}"` : cell(v as never));
    const text = report!.format === "json" ? JSON.stringify(rows, null, 2) : [c, ...rows.map((r) => c.map((k) => r[k]))].map((l) => l.map(q).join(report!.format === "tsv" ? "\t" : ",")).join("\n") + "\n";
    const r = { ...openText(report!.name, text), continental: report!.continental };
    setReport(r);
    void learn(files, r);
  };

  const learned = state?.learned;
  const title = (report?.name ?? "report").replace(/\.\w+$/, "").replace(/[-_]+/g, " ").replace(/^./, (x) => x.toUpperCase());
  const keep = async () => {
    const res = await fetch("/offline-tool.js");
    if (!res.ok) return setError("The tool couldn't be packed. Reload the page and try again.");
    save(`${(report?.name ?? "report").replace(/\.\w+$/, "")}-tool.html`, offlinePage(title, learned!, await res.text(), report?.continental), "text/html");
  };

  const install = async () => {
    const res = await fetch("/api/teach", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: files.map(({ name, format, text }) => ({ name, format, text })), report: { name: report!.name, format: report!.format, text: report!.text }, recipe: learned!.recipe, request: hint.trim() || undefined, now: started }) });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error);
    router.push(`/forge/${d.id}`);
  };

  return (
    <div className="mx-auto max-w-[1120px] px-4 py-10 sm:px-6 md:py-14">
      <h1 className="max-w-3xl font-display text-[34px] font-semibold leading-[1.06] tracking-tight sm:text-[50px]">Show it last month&apos;s report. Get a tool for the next one.</h1>
      <p className="mt-5 max-w-2xl text-[18px] leading-relaxed text-dim">
        Drop in the files you started from and the report you made. FORGE finds a rule that gives exactly that report, line for line, and asks you when more than one fits. No AI model is used and your files stay in this tab.
      </p>

      <section className="mt-10" aria-label="Your example">
        <div className="grid gap-4 md:grid-cols-2">
          <Drop
            title="What you started with"
            note="The raw files, up to four"
            files={files}
            multiple
            onFiles={(l) => take(async () => (forget(), setSample(undefined), setFiles([...(sample ? [] : files), ...(await read(l))].slice(0, 4))))}
            onRemove={(i) => (forget(), setSample(undefined), setFiles(files.filter((_, k) => k !== i)))}
          />
          <Drop
            title="The report you made"
            note="One finished file"
            files={report ? [report] : []}
            onFiles={(l) => take(async () => (forget(), setSample(undefined), setReport((await read(l))[0])))}
            onRemove={() => (forget(), setSample(undefined), setReport(undefined))}
          />
        </div>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <label className="flex-1">
            <span className="sr-only">Anything worth saying about it, in a sentence</span>
            <input value={hint} onChange={(e) => setHint(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void learn()} placeholder="Optional: one sentence about it, such as “refunds don’t count”" className="h-12 w-full rounded-lg border border-line-strong bg-coal px-4 text-[16px] text-paper placeholder:text-faint" />
          </label>
          <Button tone="molten" size="lg" disabled={!files.length || !report || !!busy} onClick={() => void learn()}>
            Find the rule
          </Button>
        </div>
        {!state && !busy && (
          <div className="mt-8">
            <Eyebrow>Or try one of these</Eyebrow>
            <ul className="mt-3 grid gap-3 md:grid-cols-3">
              {TEACH_SAMPLES.map((s) => (
                <li key={s.id}>
                  <button onClick={() => choose(s)} className="h-full w-full rounded-2xl border border-line bg-coal/60 p-4 text-left transition-colors hover:border-line-strong">
                    <span className="block font-display text-[17px] font-semibold">{s.title}</span>
                    <span className="mt-1 block text-[14px] text-dim">{s.blurb}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && (
          <p role="alert" className="mt-4 text-[15px] text-[#f1a99b]">
            {error}
          </p>
        )}
        {busy && !state && (
          <div className="mt-6">
            <Spinner label={`${busy}…`} />
          </div>
        )}
      </section>

      <div ref={result} className="scroll-mt-20">
        {state && (
          <section className="mt-12 grid gap-6" aria-label="What FORGE learned">
            {looking !== undefined && <Spinner label={`Checking the report for a slip… ${Math.round(looking * 100)}%`} />}
            {slip && slip !== "none" && <SlipNotice slip={slip} onMend={() => mend(slip)} onLeave={() => setSlip("none")} />}
            {!learned && looking === undefined && (!slip || slip === "none") && (
              <Panel className="p-6">
                <h2 className="font-display text-[22px] font-semibold">No rule gives this report</h2>
                <p className="mt-2 max-w-2xl text-dim">FORGE won&apos;t guess. It usually helps to add a sentence about what the report shows, or a file it also draws on, such as a price list. A report with several tables or hand-written notes has to be split up first.</p>
              </Panel>
            )}
            {learned && (
              <>
                {state.question ? (
                  <QuestionCard key={state.asked} state={state} busy={busy} onAnswer={(a) => void reply(a)} />
                ) : (
                  <p className="flex items-center gap-2 text-[16px] text-steel-hi">
                    <span aria-hidden>✓</span> {state.asked ? "No more questions. Every rule that still fits agreed on all the lines FORGE tried." : "No questions. Every rule that fits agreed on all the lines FORGE tried."}
                  </p>
                )}
                <Panel tone={learned.trust === "sure" ? "steel" : undefined} className="p-5 sm:p-6">
                  <h2 className="font-display text-[24px] font-semibold">The rule</h2>
                  <p className="mt-1 text-[15px] text-dim">
                    It gives all {state.lines} lines of your report exactly.{" "}
                    {learned.trust === "guess" ? <strong className="text-amber">It&apos;s an odd rule, though, so treat it as a guess and check its work.</strong> : learned.trust === "check" && !learned.inferred.length && !learned.unused.length ? <strong className="text-amber">It&apos;s more involved than most, so read it through.</strong> : null}
                  </p>
                  {learned.unused.length > 0 && (
                    <p className="mt-3 text-[15px] text-amber">
                      You mentioned {learned.unused.join(" and ")}, but nothing in this report shows how {learned.unused.length === 1 ? "it is" : "they are"} used, so the rule leaves {learned.unused.length === 1 ? "it" : "them"} out. An example where {learned.unused.length === 1 ? "it matters" : "they matter"} would settle it.
                    </p>
                  )}
                  {learned.inferred.length > 0 && (
                    <div className="mt-3 text-[15px]">
                      <p className="text-amber">You never mentioned {learned.inferred.length === 1 ? "this" : "these"}. FORGE worked {learned.inferred.length === 1 ? "it" : "them"} out from your report, so check {learned.inferred.length === 1 ? "it" : "them"}:</p>
                      <ul className="mt-1 grid gap-1">
                        {learned.inferred.slice(0, 6).map((x) => (
                          <li key={x.value}>
                            <strong className="num">{x.value}</strong>
                            {x.where && x.where !== x.value && <span className="text-dim"> in <code className="break-words">{x.where}</code></span>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <ol className="mt-4 grid gap-2 text-[16px]">
                    {learned.steps.map((s, i) => (
                      <li key={i} className="flex gap-3">
                        <span className="num mt-0.5 w-5 shrink-0 text-right text-[14px] text-faint">{i + 1}</span>
                        <span>{s}</span>
                      </li>
                    ))}
                  </ol>
                </Panel>

                <div className="mt-4">
                  <h2 className="font-display text-[24px] font-semibold">Use it on new files</h2>
                  <div className="mt-3 flex flex-wrap items-stretch gap-3">
                    {state.slots.map((x) => (
                      <FreshFile key={x.slot} slot={x.slot} file={fresh[x.slot]} onFile={(f) => take(async () => run({ ...fresh, [x.slot]: (await read([f]))[0] }))} />
                    ))}
                    {sample && (
                      <Button className="h-auto min-h-16" onClick={() => void run(Object.fromEntries(state.slots.map((x, i) => [x.slot, openText(sample.next[i].name, sample.next[i].text)])))}>
                        Use April&apos;s files
                      </Button>
                    )}
                  </div>
                  {made && <MadeReport made={made.made && report?.continental ? { ...made, made: continental(made.made) } : made} />}
                </div>

                <Panel tone="hot" className="flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6">
                  <div className="max-w-xl">
                    <h2 className="font-display text-[20px] font-semibold">Keep it</h2>
                    <p className="mt-1 text-[15px] text-dim">One file that opens in any browser and works with no internet. It holds the rule and the names the rule uses, and none of your lines.</p>
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <Button tone="molten" size="lg" onClick={() => void keep()}>
                      Download the tool
                    </Button>
                    {!showcase && (
                      <Button size="lg" onClick={() => take(install)}>
                        Add to my toolbox
                      </Button>
                    )}
                  </div>
                </Panel>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

function Drop({ title, note, files, multiple, onFiles, onRemove }: { title: string; note: string; files: Opened[]; multiple?: boolean; onFiles: (l: File[]) => void; onRemove: (i: number) => void }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div
      className={cx("rounded-2xl border border-dashed bg-coal/60 p-5 transition-colors", over ? "border-amber" : "border-line-strong")}
      onDragOver={(e) => (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]);
      }}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-[19px] font-semibold">{title}</h2>
          <p className="text-[14px] text-faint">{note}: CSV, Excel or JSON</p>
        </div>
        <Button size="sm" onClick={() => input.current?.click()} aria-label={`Choose files: ${title}`}>
          Choose
        </Button>
        <input
          ref={input}
          type="file"
          hidden
          multiple={multiple}
          accept={ACCEPT}
          aria-label={title}
          onChange={(e) => {
            const l = [...(e.target.files ?? [])];
            e.target.value = "";
            if (l.length) onFiles(l);
          }}
        />
      </div>
      {files.map((f, i) => {
        // Short files whole; of long ones, the start.
        const few = f.table.rows.length <= 10 && !multiple ? 10 : 4;
        return (
        <div key={i} className="mt-4">
          <div className="flex items-center justify-between text-[13px]">
            <span className="font-mono text-paper">{f.name}</span>
            <button onClick={() => onRemove(i)} className="text-faint hover:text-paper" aria-label={`Remove ${f.name}`}>
              ✕
            </button>
          </div>
          {f.note && <p className="text-[13px] text-amber">{f.note}</p>}
          <Lines shown={{ columns: f.table.columns, lines: f.table.rows.slice(0, few).map((row, k) => ({ row, at: k + 1, marked: [] })), same: 0 }} />
          {f.table.rows.length > few && <p className="mt-1 text-[12px] text-faint">{f.table.rows.length - few} more lines</p>}
        </div>
        );
      })}
    </div>
  );
}

function Lines({ shown, was }: { shown: Shown; was?: Record<string, unknown> }) {
  return (
    <div className="mt-2 overflow-x-auto rounded-lg border border-line">
      <table className="w-full border-collapse text-left text-[13px]">
        <thead>
          <tr className="border-b border-line bg-iron/60">
            {shown.columns.map((c) => (
              <th key={c} scope="col" className="px-3 py-1.5 font-medium whitespace-nowrap text-dim">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.lines.map((l, i) => (
            <tr key={i} className="border-b border-line/60 last:border-0">
              {shown.columns.map((c) => {
                const hot = l.marked.includes(c);
                return (
                  <td key={c} className={cx("num px-3 py-1 whitespace-nowrap", hot ? "bg-molten/15 font-medium text-hot" : "text-paper/90")}>
                    {hot && was && <span className="mr-1.5 text-faint line-through">{cell(was[c] as never)}</span>}
                    {cell(l.row[c]) || <span className="text-faint">·</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function QuestionCard({ state, busy, onAnswer }: { state: State; busy?: string; onAnswer: (a: { option: number } | { table: Table } | "skip") => void }) {
  const q = state.question!;
  const [draft, setDraft] = useState<Table>();
  const reordered = new Set(q.options.map((o) => o.lines.map((l) => JSON.stringify(o.columns.map((c) => l.row[c]))).sort().join())).size === 1;
  return (
    <Panel tone="hot" className="p-5 sm:p-6">
      <Eyebrow>More than one rule fits</Eyebrow>
      <p className="mt-2 text-[18px]">{q.lead}</p>
      <Lines shown={q.file} was={q.was} />
      <h2 className="mt-6 font-display text-[22px] font-semibold">{q.ask}</h2>
      {reordered && <p className="text-[14px] text-dim">The lines are the same. Only their order differs.</p>}
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {q.options.map((o, i) => (
          <button key={i} disabled={!!busy} onClick={() => onAnswer({ option: i })} className="min-w-0 rounded-xl border border-line-strong bg-iron/40 p-3 text-left transition-colors hover:border-amber disabled:opacity-50" aria-label={`Answer ${i + 1}`}>
            {o.lines.length ? <Lines shown={o} /> : <span className="block p-2 text-[15px]">None of the lines the others show</span>}
            {o.same > 0 && <span className="mt-1.5 block text-[12px] text-faint">{o.same} other {o.same === 1 ? "line is" : "lines are"} the same in every answer</span>}
          </button>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {busy ? (
          <Spinner label={`${busy}…`} />
        ) : (
          <>
            <Button size="sm" onClick={() => setDraft(draft ? undefined : structuredClone(state.draft!))} aria-expanded={!!draft}>
              None of these
            </Button>
            <Button size="sm" tone="ghost" onClick={() => onAnswer("skip")}>
              That can&apos;t happen, ask another
            </Button>
          </>
        )}
      </div>
      {draft && !busy && <Editor table={draft} onChange={setDraft} onDone={() => onAnswer({ table: draft })} />}
    </Panel>
  );
}

function Editor({ table, onChange, onDone }: { table: Table; onChange: (t: Table) => void; onDone: () => void }) {
  const set = (i: number, c: string, v: string) => onChange({ ...table, rows: table.rows.map((r, k) => (k === i ? { ...r, [c]: v } : r)) });
  return (
    <div className="mt-4">
      <p className="text-[15px] text-dim">Write what the report should show:</p>
      <div className="mt-2 overflow-x-auto">
        <table className="text-[13px]">
          <thead>
            <tr>
              {table.columns.map((c) => (
                <th key={c} scope="col" className="px-1 pb-1 text-left font-medium text-dim">
                  {c}
                </th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {table.rows.map((r, i) => (
              <tr key={i}>
                {table.columns.map((c) => (
                  <td key={c} className="p-0.5">
                    <input aria-label={`${c}, line ${i + 1}`} value={cell(r[c])} onChange={(e) => set(i, c, e.target.value)} className="num w-32 rounded border border-line bg-coal px-2 py-1 text-paper" />
                  </td>
                ))}
                <td>
                  <button aria-label={`Remove line ${i + 1}`} className="px-2 text-faint hover:text-paper" onClick={() => onChange({ ...table, rows: table.rows.filter((_, k) => k !== i) })}>
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={() => onChange({ ...table, rows: [...table.rows, Object.fromEntries(table.columns.map((c) => [c, ""]))] })}>
          Add a line
        </Button>
        <Button size="sm" tone="molten" onClick={onDone}>
          This is right
        </Button>
      </div>
    </div>
  );
}

function SlipNotice({ slip, onMend, onLeave }: { slip: Slip; onMend: () => void; onLeave: () => void }) {
  return (
    <Panel tone="brass" className="p-5 sm:p-6">
      <h2 className="font-display text-[22px] font-semibold">One figure doesn&apos;t fit</h2>
      <p className="mt-1 max-w-2xl text-[16px] text-dim">
        Every other cell follows one rule. By that rule, “{slip.column}” on line {slip.row + 1} should be <strong className="num text-steel-hi">{like(slip)}</strong>, but your report says <strong className="num text-amber">{cell(slip.says)}</strong>.
      </p>
      <Lines shown={{ columns: slip.columns, lines: [{ row: { ...slip.line, [slip.column]: like(slip) } as never, at: slip.row + 1, marked: [slip.column] }], same: 0 }} was={slip.line} />
      <div className="mt-4 flex gap-2">
        <Button tone="brass" onClick={onMend}>
          Correct it and go on
        </Button>
        <Button tone="ghost" onClick={onLeave}>
          The report is right
        </Button>
      </div>
    </Panel>
  );
}

function FreshFile({ slot, file, onFile }: { slot: string; file?: Opened; onFile: (f: File) => void }) {
  const [over, setOver] = useState(false);
  return (
    <label
      className={cx("grid min-h-16 min-w-56 cursor-pointer content-center rounded-xl border border-dashed px-4 py-2 transition-colors focus-within:border-amber hover:border-amber", over ? "border-amber" : "border-line-strong")}
      onDragOver={(e) => (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]);
      }}
    >
      <span className="text-[15px] font-medium">{slot}</span>
      <span className="text-[13px] text-dim">{file ? `${file.name}, ${file.table.rows.length} lines` : "Choose or drop the new file"}</span>
      <input type="file" className="sr-only" accept={ACCEPT} onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
    </label>
  );
}

function MadeReport({ made }: { made: Made }) {
  const t = made.made?.table;
  return (
    <div className="mt-4" aria-live="polite">
      {made.notes.map((n, i) => (
        <p key={i} className={cx("mb-2 border-l-4 py-1 pl-3 text-[15px]", n.level === "stop" ? "border-slag text-[#f1a99b]" : "border-amber text-paper")}>
          {n.text}
        </p>
      ))}
      {made.error && <p className="text-[15px] text-[#f1a99b]">The report couldn&apos;t be made: {made.error}</p>}
      {made.made && t && (
        <>
          <Lines shown={{ columns: t.columns, lines: t.rows.slice(0, 40).map((row, i) => ({ row, at: i + 1, marked: [] })), same: 0 }} />
          {t.rows.length > 40 && <p className="mt-1 text-[12px] text-faint">{t.rows.length - 40} more lines in the file</p>}
          <Button className="mt-3" onClick={() => save(made.made!.name, made.made!.text)}>
            Save {made.made.name}
          </Button>
        </>
      )}
    </div>
  );
}
