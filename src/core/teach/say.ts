/** A question as a person should read it: what changed in the file, and how each answer differs. */
import type { Row, Table } from "../table";
import type { Question } from "./ask";
import { cellKey } from "./features";

export type Shown = { columns: string[]; lines: { row: Row; /** place in the table, from 1 */ at: number; /** cells to look at */ marked: string[] }[]; /** lines every answer shares, left out */ same: number };
export type Spoken = { /** ends where the table begins */ lead: string; file: Shown; was?: Row; ask: string; options: Shown[] };

const exact = (v: unknown) => String(v ?? "");
const key = (columns: string[], r: Row) => columns.map((c) => cellKey(r[c] ?? null)).join("\u0001");
const shown = (t: Table, lines: number[], marked: (i: number) => string[] = () => []): Shown => ({ columns: t.columns, lines: lines.map((i) => ({ row: t.rows[i], at: i + 1, marked: marked(i) })), same: t.rows.length - lines.length });

export function speak(q: Question, before: Table | undefined): Spoken {
  const table = q.tables[q.slot];
  const all = table.rows.map((_, i) => i);
  const last = table.rows.length - 1;
  const [lead, file, was] = q.small
    ? [`Say ${q.slot} held only these ${table.rows.length} lines:`, shown(table, all), undefined]
    : q.replaces !== undefined
      ? [`Say line ${q.replaces + 1} of ${q.slot} read like this instead:`, shown(table, [q.replaces], () => table.columns.filter((c) => cellKey(before?.rows[q.replaces!]?.[c] ?? null) !== cellKey(q.row[c] ?? null))), before?.rows[q.replaces]]
      : q.times
        ? [`Say ${q.slot} had ${q.times} more lines, all like this one:`, shown(table, [last]), undefined]
        : [`Say ${q.slot} had one more line:`, shown(table, [last]), undefined];
  return { lead: lead as string, file: { ...(file as Shown), same: 0 }, ...(was ? { was: was as Row } : {}), ask: q.style ? "How should the report write it?" : "What should the report show?", options: compare(q) };
}

/** Each possible report, cut down to the lines that tell it from the others. */
function compare(q: Question): Shown[] {
  const tables = q.options.map((o): Table => ({ columns: o.columns, rows: o.rows }));
  // "12.50" and "12.5" are one number, but here the writing is the question.
  const cell = q.style ? exact : (v: Row[string]) => cellKey(v ?? null);
  const keys = tables.map((t) => t.rows.map((r) => (q.style ? t.columns.map((c) => exact(r[c])).join("\u0001") : key(t.columns, r))));
  const count = (ks: string[]) => { const m = new Map<string, number>(); for (const k of ks) m.set(k, (m.get(k) ?? 0) + 1); return m; };
  const counts = keys.map(count);
  const everywhere = (k: string) => counts.every((m) => m.get(k) === counts[0].get(k));
  const only = keys.map((ks) => ks.map((k, i) => (everywhere(k) ? -1 : i)).filter((i) => i >= 0));
  // The same lines in another order, or a report short enough to take in: show all of it.
  const whole = tables.every((t) => t.rows.length <= 12) || counts.some((m, i) => i && only[0].length === 0 && only[i].length === 0 && m.size === counts[0].size);
  const moved = only.every((o) => !o.length);
  return tables.map((t, n) => {
    const marked = (i: number) => {
      if (everywhere(keys[n][i])) return moved && keys.some((ks) => ks[i] !== keys[n][i]) ? t.columns.slice(0, 1) : [];
      // The nearest line of another answer shows which cells are in question.
      const rest = tables.flatMap((u, m) => (m === n ? [] : [u.rows.map((r) => t.columns.filter((c) => cell(r[c]) !== cell(t.rows[i][c]))).filter((d) => d.length).sort((a, b) => a.length - b.length)[0]])).filter((d) => d && d.length * (q.style ? 1 : 2) <= t.columns.length);
      return rest.length ? [...new Set(rest.flat())] : t.columns;
    };
    return shown(t, whole ? t.rows.map((_, i) => i) : only[n], marked);
  });
}
