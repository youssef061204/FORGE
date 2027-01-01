/** Shared helpers for the teach-by-example tests. Truth is plain JavaScript and shares no code with FORGE. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const DAY = 86_400_000;
export const day = (ms) => new Date(ms).toISOString().slice(0, 10);
export const ms = (d) => Date.parse(`${String(d).slice(0, 10)}T00:00:00Z`);
export const plus = (d, n) => day(ms(d) + n * DAY);
export const between = (a, b) => Math.round((ms(b) - ms(a)) / DAY);
export const fix = (x, n = 2) => Math.round((x + Math.sign(x) * 1e-9) * 10 ** n) / 10 ** n;
export const sum = (rows, f) => rows.reduce((s, r) => s + Number(typeof f === "function" ? f(r) : r[f]), 0);
export const by = (rows, f) => {
  const m = new Map();
  for (const r of rows) {
    const k = typeof f === "function" ? f(r) : r[f];
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return [...m];
};
/** Sorts a copy; equal rows keep their order. */
export const sorted = (rows, f, desc = false) => [...rows].sort((a, b) => { const [x, y] = [f(a), f(b)]; return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1); });
export const dice = (r) => ({
  pick: (xs) => xs[Math.floor(r() * xs.length)],
  int: (lo, hi) => lo + Math.floor(r() * (hi - lo + 1)),
  money: (lo, hi) => fix(lo + r() * (hi - lo), 2),
  chance: (p) => r() < p,
  some: (xs, n) => { const c = [...xs]; const out = []; while (out.length < n && c.length) out.push(c.splice(Math.floor(r() * c.length), 1)[0]); return out; },
});
const cell = (v) => { const s = String(v ?? ""); return /[",\n]|^\s|\s$/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
export const csv = (name, rows) => ({ name, format: "csv", text: [Object.keys(rows[0]).join(","), ...rows.map((x) => Object.values(x).map(cell).join(","))].join("\n") + "\n" });
export const table = (name, columns, rows) => ({ files: [{ name, format: "csv", rows: [columns, ...rows.map((r) => columns.map((c) => String(r[c] ?? "")))] }] });
export const object = (name, value) => ({ files: [{ name, format: "json", value }] });
export const lines = (name, ls) => ({ files: [{ name, format: "text", lines: ls }] });

/**
 * scenario: { id, now, say, make(d, now) -> { file: rows }, answer(files, now) }
 * Each one becomes `seeds` tasks, each with a second, unseen month of files.
 */
export function build(scenarios, seeds, salt) {
  const tasks = [];
  const truths = new Map();
  scenarios.forEach((s, k) => {
    for (let v = 0, made = 0; made < seeds && v < seeds * 40; v++) {
      const seed = salt + 1000 * (k + 1) + v;
      const now = `${plus("2026-03-04", Math.floor(rng(seed)() * 500))}T09:00:00Z`;
      const later = `${plus(now, 31)}T09:00:00Z`;
      const a = s.make(dice(rng(seed * 31 + 1)), now.slice(0, 10));
      const b = s.make(dice(rng(seed * 31 + 2)), later.slice(0, 10));
      const files = (x) => Object.entries(x).map(([n, rows]) => csv(`${n}.csv`, rows));
      const [ea, eb] = [s.answer(a, now.slice(0, 10)), s.answer(b, later.slice(0, 10))];
      const size = (e) => (e.files[0].rows ? e.files[0].rows.length - 1 : e.files[0].lines ? e.files[0].lines.length : Object.keys(e.files[0].value).length);
      const id = `${s.id}-${made}`;
      // An empty report teaches nothing, and an empty second report can't tell right from wrong.
      if (size(ea) < (s.least ?? 2) || size(eb) < 1) continue;
      tasks.push({ id, family: s.id, request: s.say, now, files: files(a), connectors: [], expect: ea, probe: { now: later, files: files(b), expect: eb } });
      truths.set(id, (x, t) => s.answer(x, t.slice(0, 10)));
      made++;
    }
  });
  return { tasks, truths };
}
