/**
 * Synthetic lessons for the Teach page: last month's files, the report someone
 * made from them by hand, and this month's files. The reports are worked out
 * by plain code here, so a test can check what FORGE learned against them.
 */
import { rng } from "../core/verify/variants";

type Row = Record<string, string | number>;
export type TeachSample = {
  id: string;
  title: string;
  blurb: string;
  hint: string;
  now: string;
  later: string;
  files: { name: string; text: string }[];
  report: { name: string; text: string };
  next: { name: string; text: string }[];
  /** The right report for this month's files. */
  right: string;
};

const pad = (n: number) => String(n).padStart(2, "0");
const cents = (x: number) => Math.round(x * 100 + 1e-7) / 100;
const csv = (rows: Row[]) => [Object.keys(rows[0]), ...rows.map((r) => Object.values(r))].map((r) => r.join(",")).join("\n") + "\n";

const MENU: Row[] = [
  { item: "Flat white", kind: "Coffee", price: "3.80", cost: "0.95" },
  { item: "Espresso", kind: "Coffee", price: "2.60", cost: "0.60" },
  { item: "Mocha", kind: "Coffee", price: "4.20", cost: "1.30" },
  { item: "Green tea", kind: "Tea", price: "2.90", cost: "0.40" },
  { item: "Chai", kind: "Tea", price: "3.40", cost: "0.75" },
  { item: "Croissant", kind: "Bakery", price: "2.75", cost: "1.10" },
  { item: "Brownie", kind: "Bakery", price: "3.10", cost: "1.05" },
  { item: "Toastie", kind: "Lunch", price: "6.50", cost: "2.40" },
];
function sales(seed: number, month: number, lines: number, states: string[]): Row[] {
  const r = rng(seed);
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  return Array.from({ length: lines }, (_, i) => ({ day: 1 + Math.floor((i * 28) / lines), item: String(pick(MENU).item), qty: 1 + Math.floor(r() * 4), status: pick(states) })).map((x) => ({ date: `2026-${pad(month)}-${pad(x.day)}`, item: x.item, qty: x.qty, status: x.status }));
}
/** Sales and profit for each kind of product, best first, with a total line. Refunds left out. */
function byKind(rows: Row[], slip?: (line: Row) => Row): string {
  const m = new Map<string, { sold: number; sales: number; profit: number }>();
  for (const s of rows) {
    if (s.status !== "paid") continue;
    const p = MENU.find((x) => x.item === s.item)!;
    const g = m.get(String(p.kind)) ?? { sold: 0, sales: 0, profit: 0 };
    g.sold += Number(s.qty);
    g.sales += Number(s.qty) * Number(p.price);
    g.profit += Number(s.qty) * (Number(p.price) - Number(p.cost));
    m.set(String(p.kind), g);
  }
  const lines = [...m].sort((a, b) => cents(b[1].sales) - cents(a[1].sales));
  const sum = (f: "sold" | "sales" | "profit") => lines.reduce((t, [, g]) => t + g[f], 0);
  const out: Row[] = lines.map(([kind, g]) => ({ kind, sold: g.sold, sales: cents(g.sales).toFixed(2), profit: cents(g.profit).toFixed(2) }));
  return csv([...(slip ? out.map((l, i) => (i === 1 ? slip(l) : l)) : out), { kind: "Total", sold: sum("sold"), sales: cents(sum("sales")).toFixed(2), profit: cents(sum("profit")).toFixed(2) }]);
}

const CREW = ["Ada", "Bruno", "Chidi", "Dana", "Elif"];
function shifts(seed: number, month: number, lines: number): Row[] {
  const r = rng(seed);
  return Array.from({ length: lines }, (_, i) => {
    const start = pick2([7, 9, 12, 18, 22], r);
    const long = pick2([240, 300, 360, 450, 480], r);
    const end = (start * 60 + long) % 1440;
    return { date: `2026-${pad(month)}-${pad(1 + Math.floor((i * 28) / lines))}`, name: CREW[Math.floor(r() * CREW.length)], start: `${pad(start)}:00`, end: `${pad(Math.floor(end / 60))}:${pad(end % 60)}` };
  });
}
const pick2 = <T,>(xs: T[], r: () => number) => xs[Math.floor(r() * xs.length)];
/** Hours and pay for each person at 14.50 an hour. Night shifts run past midnight. */
function pay(rows: Row[]): string {
  const minutes = (t: string | number) => Number(String(t).slice(0, 2)) * 60 + Number(String(t).slice(3));
  const m = new Map<string, number>();
  for (const s of rows) m.set(String(s.name), (m.get(String(s.name)) ?? 0) + ((minutes(s.end) - minutes(s.start) + 1440) % 1440));
  return csv([...m].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([name, min]) => ({ name, hours: min / 60, pay: cents((min / 60) * 14.5).toFixed(2) })));
}

const march = sales(31, 3, 38, ["paid", "paid", "paid", "refunded"]);
const april = sales(47, 4, 44, ["paid", "paid", "paid", "refunded", "void"]);
const plain = april.filter((s) => s.status !== "void");
const menu = { name: "menu.csv", text: csv(MENU) };
const [early, late] = [shifts(5, 3, 26), shifts(8, 4, 30)];

export const TEACH_SAMPLES: TeachSample[] = [
  {
    id: "cafe",
    title: "Café month-end",
    blurb: "Two files become sales and profit by product type, with a total line.",
    hint: "",
    now: "2026-04-01T09:00:00Z",
    later: "2026-05-01T09:00:00Z",
    files: [{ name: "sales.csv", text: csv(march) }, menu],
    report: { name: "month-end.csv", text: byKind(march) },
    next: [{ name: "sales.csv", text: csv(april) }, menu],
    right: byKind(april),
  },
  {
    id: "pay",
    title: "Hours and pay",
    blurb: "Clock times, some past midnight, become hours and wages. Nobody mentions the rate.",
    hint: "",
    now: "2026-04-01T09:00:00Z",
    later: "2026-05-01T09:00:00Z",
    files: [{ name: "shifts.csv", text: csv(early) }],
    report: { name: "pay.csv", text: pay(early) },
    next: [{ name: "shifts.csv", text: csv(late) }],
    right: pay(late),
  },
  {
    id: "slip",
    title: "A report with a typo",
    blurb: "One figure was typed wrong. FORGE finds which one.",
    hint: "Refunds don't count.",
    now: "2026-04-01T09:00:00Z",
    later: "2026-05-01T09:00:00Z",
    files: [{ name: "sales.csv", text: csv(march) }, menu],
    report: { name: "month-end.csv", text: byKind(march, (l) => ({ ...l, sales: String(l.sales).replace(/^(\d)(\d)/, "$2$1") })) },
    next: [{ name: "sales.csv", text: csv(plain) }, menu],
    right: byKind(plain),
  },
];
