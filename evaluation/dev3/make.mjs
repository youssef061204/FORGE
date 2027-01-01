/**
 * Development tasks for the candidate selector: 50 families x 44 variations.
 *
 *   node evaluation/dev3/make.mjs        writes evaluation/dev3/tasks.jsonl
 *
 * Answers come from the plain JavaScript below, which shares no code with
 * FORGE. Every task also carries a probe: a second input and a second date
 * with their own answer, so a program that is right by luck is labelled wrong.
 * Families, not tasks, are split between training and testing. This set is for
 * development only; published numbers come from the frozen sets.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { api, calendar, cell, chat, mail, notify } from "../test3/lib.mjs";

const VARIATIONS = 44;
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 16) + ":00Z";
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const at = (d) => Date.parse(d.slice(0, 10));
const r2 = (x, n) => Math.round((x + Number.EPSILON) * 10 ** n) / 10 ** n;
const total = (rows, k) => r2(rows.reduce((s, r) => s + Number(r[k]), 0), 6);
const group = (rows, k) => { const m = new Map(); for (const r of rows) { const v = typeof k === "function" ? k(r) : r[k]; m.set(v, [...(m.get(v) ?? []), r]); } return [...m]; };
const table = (rows, cols) => [cols, ...rows.map((r) => cols.map((c) => String(r[c] ?? "")))];

const PEOPLE = ["Amara", "Bruno", "Chiyo", "Dmitri", "Esme", "Farid", "Greta", "Hugo", "Ines", "Jonas"];
// file, plural, id, name, category + values, number, date, person, state + [open, done]
const D = [
  ["repairs", "repair jobs", "job", "device", "shop", ["Harbour", "Station", "Mill"], "cost", "promised", "customer", "state", ["waiting", "done"], ["Kettle", "Radio", "Lamp", "Toaster", "Drill", "Camera", "Fan", "Clock"]],
  ["seedlings", "seedlings", "tag", "plant", "bed", ["north", "south", "glasshouse"], "height", "transplant_on", "gardener", "status", ["growing", "moved"], ["Tomato", "Basil", "Leek", "Chard", "Squash", "Fennel", "Pepper", "Kale"]],
  ["loans", "loaned tools", "ref", "tool", "branch", ["East", "West", "Dock"], "deposit", "return_by", "member", "status", ["out", "back"], ["Saw", "Ladder", "Sander", "Wrench", "Jack", "Level", "Trowel", "Router"]],
  ["films", "screenings", "code", "film", "screen", ["One", "Two", "Attic"], "tickets", "shown_on", "host", "status", ["planned", "shown"], ["Vertigo", "Ran", "Heat", "Alien", "Playtime", "Solaris", "Amelie", "Brazil"]],
  ["claims", "claims", "claim", "item", "region", ["coast", "valley", "city"], "amount", "respond_by", "agent", "status", ["open", "settled"], ["Roof", "Window", "Boiler", "Fence", "Carpet", "Door", "Shed", "Pipe"]],
  ["pets", "pet visits", "visit", "pet", "species", ["cat", "dog", "rabbit"], "fee", "next_visit", "owner", "status", ["booked", "seen"], ["Miso", "Biscuit", "Olive", "Pepper", "Ziggy", "Mango", "Clover", "Pixel"]],
  ["grants", "grant bids", "bid", "project", "fund", ["arts", "science", "youth"], "requested", "closes_on", "lead", "stage", ["drafting", "sent"], ["Mural", "Robotics", "Choir", "Archive", "Garden", "Podcast", "Museum", "Theatre"]],
  ["trucks", "truck services", "plate", "truck", "depot", ["Lyon", "Metz", "Brest"], "mileage", "service_by", "driver", "status", ["pending", "serviced"], ["Falcon", "Heron", "Swift", "Raven", "Osprey", "Wren", "Kite", "Robin"]],
  ["samples", "lab samples", "sample", "compound", "fridge", ["A", "B", "C"], "volume", "expires_on", "chemist", "status", ["kept", "discarded"], ["Ethanol", "Buffer", "Saline", "Agar", "Glycine", "Tris", "Urea", "Citrate"]],
  ["courses", "courses", "course_id", "course", "faculty", ["law", "music", "maths"], "seats", "starts_on", "tutor", "status", ["open", "closed"], ["Logic", "Harmony", "Algebra", "Torts", "Opera", "Topology", "Ethics", "Rhythm"]],
  ["wines", "wine lots", "lot", "wine", "cellar", ["upper", "lower", "annex"], "bottles", "drink_by", "buyer", "status", ["stored", "sold"], ["Rioja", "Malbec", "Chianti", "Syrah", "Merlot", "Gamay", "Barolo", "Tokaji"]],
].map(([file, plural, id, name, cat, cats, num, date, who, flag, flags, names]) => ({ file, plural, id, name, cat, cats, num, date, who, flag, flags, names }));

/** Distinct numbers and dates, so no answer depends on how ties are broken. */
function rowsFor(d, r, now, n = 6 + Math.floor(r() * 3)) {
  const names = [...d.names].sort(() => r() - 0.5);
  const nums = new Set(), dates = new Set();
  while (nums.size < n) nums.add(5 + Math.floor(r() * 95) * (r() < 0.3 ? 3 : 1));
  while (dates.size < n) dates.add(Math.floor(r() * 40) - 18);
  const N = [...nums], T = [...dates], people = [...PEOPLE].sort(() => r() - 0.5);
  return Array.from({ length: n }, (_, i) => ({ [d.id]: `${d.id[0].toUpperCase()}${11 + i * 7}`, [d.name]: names[i % names.length] + (i >= names.length ? " II" : ""), [d.cat]: d.cats[i < 3 ? i : Math.floor(r() * 3)], [d.num]: N[i], [d.date]: day(at(now) + T[i] * DAY), [d.who]: people[i % 5], [d.flag]: d.flags[i < 2 ? i : r() < 0.6 ? 0 : 1] }));
}
const EVENTS = ["Fitting", "Standup", "Tasting", "Recital", "Handover", "Rehearsal", "Briefing", "Workshop"];
const PLACES = ["Attic", "Barn", "Cabin"];
function eventsFor(r, now, n = 6) {
  const base = at(now) + 8 * 3600_000;
  const names = [...EVENTS].sort(() => r() - 0.5);
  return Array.from({ length: n }, (_, i) => {
    const start = base + Math.floor(r() * 3) * DAY + (Math.floor(r() * 36) * 15 + i) * 60_000;
    return { id: `v${i + 1}`, title: names[i], start: iso(start), end: iso(start + (2 + Math.floor(r() * 7)) * 15 * 60_000), location: PLACES[Math.floor(r() * 3)] };
  });
}

const csvOf = (name, rows) => ({ name, format: "csv", text: [Object.keys(rows[0]).join(","), ...rows.map((x) => Object.values(x).map(cell).join(","))].join("\n") + "\n" });
const file = (name, cols, rows, anyOrder) => ({ files: [{ name, format: "csv", rows: table(rows, cols), ...(anyOrder ? { anyOrder } : {}) }] });
const value = (name, v) => ({ files: [{ name, format: "json", value: v }] });
const calls = (op, list) => ({ calls: list.map((args) => ({ op, args })) });
const plainRows = (d) => (r, now) => ({ rows: rowsFor(d, r, now) });
const withCsv = (d) => ({ data: plainRows(d), files: (x) => [csvOf(`${d.file}.csv`, x.rows)] });
const withEvents = () => ({ data: (r, now) => ({ rows: eventsFor(r, now) }), files: () => [], services: (x) => [calendar(x.rows)] });

// Each family: (d, r) => { say: [phrasings], input: {data, files, services}, answer(x, now), schedule? }
const F = {
  over: (d, r) => { const k = 20 + Math.floor(r() * 30); return { ...withCsv(d), say: [`Keep the ${d.plural} in ${d.file}.csv with ${d.num} over ${k} and save big.csv with ${d.name} and ${d.num}.`, `Which ${d.plural} have a ${d.num} above ${k}? Write ${d.name} and ${d.num} to big.csv.`, `big.csv: ${d.name}, ${d.num} for rows of ${d.file}.csv where ${d.num} is greater than ${k}.`], answer: (x) => file("big.csv", [d.name, d.num], x.rows.filter((q) => q[d.num] > k)) }; },
  within: (d, r) => { const c = d.cats[Math.floor(r() * 3)]; return { ...withCsv(d), say: [`Save only the rows of ${d.file}.csv whose ${d.cat} is ${c} as part.csv, all columns.`, `I just need the ${c} ${d.plural}. Copy those rows of ${d.file}.csv to part.csv.`], answer: (x) => file("part.csv", Object.keys(x.rows[0]), x.rows.filter((q) => q[d.cat] === c)) }; },
  sumMap: (d) => ({ ...withCsv(d), say: [`Add up ${d.num} per ${d.cat} in ${d.file}.csv. Save sums.json as an object from ${d.cat} to its total.`, `sums.json should map every ${d.cat} to its summed ${d.num} from ${d.file}.csv.`], answer: (x) => value("sums.json", Object.fromEntries(group(x.rows, d.cat).map(([k, q]) => [k, total(q, d.num)]))) }),
  countWho: (d) => ({ ...withCsv(d), say: [`How many ${d.plural} does each ${d.who} have in ${d.file}.csv? Save counts.csv with ${d.who} and count.`, `Count rows per ${d.who} from ${d.file}.csv into counts.csv (${d.who}, count).`], answer: (x) => file("counts.csv", [d.who, "count"], group(x.rows, d.who).map(([k, q]) => ({ [d.who]: k, count: q.length })), true) }),
  meanCat: (d) => ({ ...withCsv(d), say: [`Average ${d.num} by ${d.cat} from ${d.file}.csv, one decimal place, to means.csv with ${d.cat} and mean.`, `For each ${d.cat} give the mean ${d.num} rounded to 1 decimal. Columns ${d.cat}, mean. File means.csv.`], answer: (x) => file("means.csv", [d.cat, "mean"], group(x.rows, d.cat).map(([k, q]) => ({ [d.cat]: k, mean: r2(total(q, d.num) / q.length, 1) })), true) }),
  topk: (d, r) => { const k = 2 + Math.floor(r() * 2); return { ...withCsv(d), say: [`Give me the ${k} ${d.plural} with the highest ${d.num} from ${d.file}.csv, biggest first, as top.csv with ${d.name} and ${d.num}.`, `top.csv = the ${k} largest by ${d.num}, ${d.name} and ${d.num} only, descending.`], answer: (x) => file("top.csv", [d.name, d.num], [...x.rows].sort((a, b) => b[d.num] - a[d.num]).slice(0, k)) }; },
  byDate: (d) => ({ ...withCsv(d), say: [`Sort ${d.file}.csv by ${d.date}, oldest first, and save sorted.csv.`, `Put ${d.file}.csv in order of ${d.date} from earliest to latest; same columns; sorted.csv.`], answer: (x) => file("sorted.csv", Object.keys(x.rows[0]), [...x.rows].sort((a, b) => at(a[d.date]) - at(b[d.date]))) }),
  latest: (d) => ({ ...withCsv(d), say: [`For each ${d.who} in ${d.file}.csv keep only the row with the latest ${d.date}. Save latest.csv with all columns.`, `One row per ${d.who}: their most recent ${d.date}. Take ${d.file}.csv, write latest.csv.`], answer: (x) => file("latest.csv", Object.keys(x.rows[0]), group(x.rows, d.who).map(([, q]) => [...q].sort((a, b) => at(b[d.date]) - at(a[d.date]))[0]), true) }),
  join: (d) => ({ data: (r, now) => ({ rows: rowsFor(d, r, now), more: [...d.cats].sort(() => r() - 0.5).map((c, i) => ({ [d.cat]: c, manager: PEOPLE[(i * 3 + Math.floor(r() * 3)) % 10] })) }), files: (x) => [csvOf(`${d.file}.csv`, x.rows), csvOf("managers.csv", x.more)], say: [`Add the manager of each ${d.cat} from managers.csv to ${d.file}.csv. Save joined.csv with ${d.name}, ${d.cat} and manager.`, `Look up who manages every row's ${d.cat} (managers.csv) and write ${d.name}, ${d.cat}, manager to joined.csv.`], answer: (x) => file("joined.csv", [d.name, d.cat, "manager"], x.rows.map((q) => ({ ...q, manager: x.more.find((m) => m[d.cat] === q[d.cat]).manager }))) }),
  missing: (d) => ({ data: (r, now) => { const rows = rowsFor(d, r, now); return { rows, more: rows.filter((_, i) => i % 2 === Math.floor(r() * 1.99)).map((q) => ({ [d.id]: q[d.id], checked: "yes" })).concat([{ [d.id]: "Z99", checked: "yes" }]) }; }, files: (x) => [csvOf(`${d.file}.csv`, x.rows), csvOf("checked.csv", x.more)], say: [`Which ${d.plural} in ${d.file}.csv are not in checked.csv? Match on ${d.id} and save todo.csv with ${d.id} and ${d.name}.`, `todo.csv: ${d.id} and ${d.name} of everything in ${d.file}.csv that checked.csv doesn't list.`], answer: (x) => file("todo.csv", [d.id, d.name], x.rows.filter((q) => !x.more.some((m) => m[d.id] === q[d.id]))) }),
  rate: (d, r) => { const p = [5, 8, 12, 20][Math.floor(r() * 4)]; return { ...withCsv(d), say: [`Add a column raised to ${d.file}.csv: ${d.num} plus ${p}%, two decimals at most. Save raised.csv with ${d.name}, ${d.num}, raised.`, `raised = ${d.num} increased by ${p} percent, rounded to 2 decimals. Write ${d.name}, ${d.num}, raised to raised.csv.`], answer: (x) => file("raised.csv", [d.name, d.num, "raised"], x.rows.map((q) => ({ ...q, raised: r2((q[d.num] * (100 + p)) / 100, 2) }))) }; },
  share: (d) => ({ ...withCsv(d), say: [`What percentage of all ${d.num} does each ${d.cat} account for? One decimal, to portion.csv with ${d.cat} and percent, from ${d.file}.csv.`, `portion.csv: ${d.cat}, percent (its part of the overall ${d.num}, 1 decimal).`], answer: (x) => file("portion.csv", [d.cat, "percent"], group(x.rows, d.cat).map(([k, q]) => ({ [d.cat]: k, percent: r2((100 * total(q, d.num)) / total(x.rows, d.num), 1) })), true) }),
  best: (d) => ({ ...withCsv(d), say: [`In every ${d.cat}, which ${d.name} has the greatest ${d.num}? Save best.csv with ${d.cat}, ${d.name}, ${d.num}.`, `best.csv: the row with the largest ${d.num} for each ${d.cat}, columns ${d.cat}, ${d.name}, ${d.num}.`], answer: (x) => file("best.csv", [d.cat, d.name, d.num], group(x.rows, d.cat).map(([, q]) => [...q].sort((a, b) => b[d.num] - a[d.num])[0]), true) }),
  rename: (d) => ({ ...withCsv(d), say: [`From ${d.file}.csv make tidy.csv with ${d.who} first, then ${d.name} renamed to label.`, `tidy.csv needs two columns: ${d.who}, and label which is ${d.name}.`], answer: (x) => file("tidy.csv", [d.who, "label"], x.rows.map((q) => ({ [d.who]: q[d.who], label: q[d.name] }))) }),
  facts: (d) => ({ ...withCsv(d), say: [`Save facts.json with rows (how many rows), total (sum of ${d.num}) and largest (biggest ${d.num}) for ${d.file}.csv.`, `One JSON object facts.json for ${d.file}.csv: rows, total and largest, the last two about ${d.num}.`], answer: (x) => value("facts.json", { rows: x.rows.length, total: total(x.rows, d.num), largest: Math.max(...x.rows.map((q) => q[d.num])) }) }),
  labels: (d) => ({ data: (r, now) => ({ rows: rowsFor(d, r, now).map((q) => ({ [d.name]: q[d.name], labels: ["red", "blue", "gold", "grey"].filter(() => r() < 0.6).join(";") || "red" })) }), files: (x) => [csvOf(`${d.file}.csv`, x.rows)], say: [`labels in ${d.file}.csv holds words separated by semicolons. Count how often every label occurs and save labels.json, label to count.`, `Tally the ;-separated labels of ${d.file}.csv into labels.json (an object of label to number).`], answer: (x) => value("labels.json", Object.fromEntries(group(x.rows.flatMap((q) => q.labels.split(";").map((l) => ({ l }))), "l").map(([k, q]) => [k, q.length]))) }),
  logs: (d) => ({ data: (r) => ({ rows: Array.from({ length: 7 }, (_, i) => ({ level: i === 0 ? "FAULT" : ["INFO", "FAULT", "WARN"][Math.floor(r() * 3)], unit: d.names[(i * 3) % 8].toLowerCase(), ms: 10 + Math.floor(r() * 900) })) }), files: (x) => [{ name: "machine.log.txt", format: "text", text: x.rows.map((q) => `${q.level} ${q.unit} took ${q.ms}ms`).join("\n") + "\n" }], say: ["Lines in machine.log.txt look like 'FAULT name took 12ms'. Save the FAULT ones to faults.csv with unit (the name) and ms (the number).", "Pull every FAULT line out of machine.log.txt into faults.csv: unit, ms (digits only)."], answer: (x) => file("faults.csv", ["unit", "ms"], x.rows.filter((q) => q.level === "FAULT")) }),
  blanks: (d) => ({ data: (r, now) => ({ rows: rowsFor(d, r, now).map((q, i) => ({ [d.name]: q[d.name], [d.who]: i % 3 === 1 ? "" : q[d.who] })) }), files: (x) => [csvOf(`${d.file}.csv`, x.rows)], say: [`Where ${d.who} is empty in ${d.file}.csv write nobody instead. Save filled.csv.`, `Fill blank ${d.who} cells with the word nobody; keep everything else; filled.csv.`], answer: (x) => file("filled.csv", [d.name, d.who], x.rows.map((q) => ({ ...q, [d.who]: q[d.who] || "nobody" }))) }),
  sentence: (d) => ({ ...withCsv(d), say: [`Write lines.txt with one line per row of ${d.file}.csv, like "Name: 12" using ${d.name} and ${d.num}.`, `lines.txt: for each row, the ${d.name}, a colon, a space and the ${d.num}.`], answer: (x) => ({ files: [{ name: "lines.txt", format: "text", lines: x.rows.map((q) => `${q[d.name]}: ${q[d.num]}`) }] }) }),
  tidyCase: (d) => ({ data: (r, now) => ({ rows: rowsFor(d, r, now).map((q, i) => ({ [d.name]: (i % 2 ? " " : "") + q[d.name] + (i % 3 ? "" : "  "), [d.num]: q[d.num] })) }), files: (x) => [csvOf(`${d.file}.csv`, x.rows)], say: [`Clean ${d.name} in ${d.file}.csv: no spaces around it and all capitals. Save clean.csv with the same columns.`, `Trim and uppercase ${d.name}; leave ${d.num}; output clean.csv.`], answer: (x) => file("clean.csv", [d.name, d.num], x.rows.map((q) => ({ ...q, [d.name]: q[d.name].trim().toUpperCase() }))) }),
  middle: (d) => ({ ...withCsv(d), say: [`Median ${d.num} for each ${d.cat} of ${d.file}.csv, to median.json as an object keyed by ${d.cat}.`, `median.json: ${d.cat} to the median of ${d.num}.`], answer: (x) => value("median.json", Object.fromEntries(group(x.rows, d.cat).map(([k, q]) => { const v = q.map((z) => z[d.num]).sort((a, b) => a - b); const h = v.length >> 1; return [k, v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2]; }))) }),
  distinct: (d) => ({ ...withCsv(d), say: [`List the different ${d.who} values in ${d.file}.csv alphabetically as names.json, a plain list.`, `names.json = every distinct ${d.who}, A to Z, JSON array of strings.`], answer: (x) => value("names.json", [...new Set(x.rows.map((q) => q[d.who]))].sort()) }),
  aboveMean: (d) => ({ ...withCsv(d), say: [`Which ${d.plural} have a ${d.num} higher than the average ${d.num}? Save above.csv with ${d.name} and ${d.num}.`, `above.csv: ${d.name}, ${d.num} of rows in ${d.file}.csv beating the mean ${d.num}.`], answer: (x) => file("above.csv", [d.name, d.num], x.rows.filter((q) => q[d.num] > total(x.rows, d.num) / x.rows.length)) }),
  both: (d, r) => { const k = 15 + Math.floor(r() * 20); return { ...withCsv(d), say: [`Rows of ${d.file}.csv that are ${d.flags[0]} and have ${d.num} of at least ${k}: save ${d.name}, ${d.who} to pick.csv.`, `pick.csv with ${d.name} and ${d.who}, only ${d.flag} ${d.flags[0]} and ${d.num} ${k} or more.`], answer: (x) => file("pick.csv", [d.name, d.who], x.rows.filter((q) => q[d.flag] === d.flags[0] && q[d.num] >= k)) }; },
  groupsOver: (d, r) => { const k = 60 + Math.floor(r() * 60); return { ...withCsv(d), say: [`Which ${d.cat} values add up to more than ${k} in ${d.num}? Save heavy.csv with ${d.cat} and total, from ${d.file}.csv.`, `heavy.csv: ${d.cat}, total for groups whose summed ${d.num} exceeds ${k}.`], answer: (x) => file("heavy.csv", [d.cat, "total"], group(x.rows, d.cat).map(([c, q]) => ({ [d.cat]: c, total: total(q, d.num) })).filter((q) => q.total > k), true) }; },
  band: (d, r) => { const k = 25 + Math.floor(r() * 25); return { ...withCsv(d), say: [`Label each row of ${d.file}.csv: size is large when ${d.num} is ${k} or more, otherwise small. Save sized.csv with ${d.name} and size.`, `sized.csv (${d.name}, size): large from ${k} ${d.num} upwards, small below.`], answer: (x) => file("sized.csv", [d.name, "size"], x.rows.map((q) => ({ ...q, size: q[d.num] >= k ? "large" : "small" }))) }; },
  // ---- dates
  overdue: (d) => ({ ...withCsv(d), say: [`Which ${d.plural} are past their ${d.date} and still ${d.flags[0]}? Save overdue.csv with ${d.name} and ${d.date}.`, `overdue.csv: ${d.name}, ${d.date} where ${d.date} is before today and ${d.flag} is ${d.flags[0]}.`], answer: (x, now) => file("overdue.csv", [d.name, d.date], x.rows.filter((q) => at(q[d.date]) < at(now) && q[d.flag] === d.flags[0])) }),
  soon: (d, r) => { const k = 5 + Math.floor(r() * 6); return { ...withCsv(d), say: [`List ${d.plural} from ${d.file}.csv whose ${d.date} falls from today through the next ${k} days. Save soon.csv with ${d.name} and ${d.date}.`, `soon.csv: ${d.name}, ${d.date} for anything due today or up to ${k} days from now.`], answer: (x, now) => file("soon.csv", [d.name, d.date], x.rows.filter((q) => { const g = (at(q[d.date]) - at(now)) / DAY; return g >= 0 && g <= k; })) }; },
  countdown: (d) => ({ ...withCsv(d), say: [`Add days_left, the number of days from today until ${d.date}, negative if it has passed. Save left.csv with ${d.name} and days_left from ${d.file}.csv.`, `left.csv: ${d.name}, days_left (today to ${d.date}, below zero when late).`], answer: (x, now) => file("left.csv", [d.name, "days_left"], x.rows.map((q) => ({ ...q, days_left: (at(q[d.date]) - at(now)) / DAY }))) }),
  perMonth: (d) => ({ ...withCsv(d), say: [`Total ${d.num} per calendar month of ${d.date} in ${d.file}.csv. Save months.json, YYYY-MM to total.`, `months.json maps the month (YYYY-MM) of ${d.date} to the sum of ${d.num}.`], answer: (x) => value("months.json", Object.fromEntries(group(x.rows, (q) => q[d.date].slice(0, 7)).map(([k, q]) => [k, total(q, d.num)]))) }),
  stale: (d, r) => { const k = 6 + Math.floor(r() * 6); return { ...withCsv(d), say: [`Find ${d.plural} whose ${d.date} was more than ${k} days ago. stale.json should be a list of their ${d.id}.`, `stale.json: JSON list of ${d.id} where ${d.date} is over ${k} days in the past, from ${d.file}.csv.`], answer: (x, now) => value("stale.json", x.rows.filter((q) => (at(now) - at(q[d.date])) / DAY > k).map((q) => q[d.id])) }; },
  weekend: (d) => ({ ...withCsv(d), say: [`Which ${d.plural} have a ${d.date} on a Saturday or Sunday? weekend.csv with ${d.name}, ${d.date}.`, `Save weekend.csv: rows of ${d.file}.csv falling on a weekend by ${d.date}, columns ${d.name} and ${d.date}.`], answer: (x) => file("weekend.csv", [d.name, d.date], x.rows.filter((q) => [0, 6].includes(new Date(q[d.date]).getUTCDay()))) }),
  workdays: (d, r) => { const k = 2 + Math.floor(r() * 5); return { ...withCsv(d), say: [`Add follow_up, ${k} business days after ${d.date} (skip Saturdays and Sundays). Save follow.csv with ${d.name} and follow_up from ${d.file}.csv.`, `follow.csv: ${d.name}, follow_up = ${d.date} + ${k} working days.`], answer: (x) => file("follow.csv", [d.name, "follow_up"], x.rows.map((q) => { let t = at(q[d.date]); for (let i = 0; i < k; ) { t += DAY; if (![0, 6].includes(new Date(t).getUTCDay())) i++; } return { ...q, follow_up: day(t) }; })) }; },
  minutesDay: () => ({ ...withEvents(), say: ["How many minutes of calendar events do I have on each date? Save load.json from date to minutes, counting each event on the day it starts.", "load.json: an object of start date (YYYY-MM-DD) to total event minutes from my calendar."], answer: (x) => value("load.json", Object.fromEntries(group(x.rows, (e) => e.start.slice(0, 10)).map(([k, q]) => [k, q.reduce((s, e) => s + (Date.parse(e.end) - Date.parse(e.start)) / 60000, 0)]))) }),
  collide: () => ({ ...withEvents(), say: ["Which of my calendar events collide with another one in the same location? Save collide.json as a list of titles, by start time.", "Find double-booked locations on my calendar: collide.json, the titles of events sharing a location and overlapping in time, earliest start first."], answer: (x) => value("collide.json", x.rows.filter((a) => x.rows.some((b) => a !== b && a.location === b.location && a.start < b.end && b.start < a.end)).sort((a, b) => (a.start < b.start ? -1 : 1)).map((e) => e.title)) }),
  longer: (_, r) => { const k = [45, 60, 75, 90][Math.floor(r() * 4)]; return { ...withEvents(), say: [`Save the calendar events that last longer than ${k} minutes to long.csv with title and minutes.`, `long.csv: title, minutes for every event on my calendar over ${k} minutes long.`], answer: (x) => file("long.csv", ["title", "minutes"], x.rows.map((e) => ({ ...e, minutes: (Date.parse(e.end) - Date.parse(e.start)) / 60000 })).filter((e) => e.minutes > k)) }; },
  tomorrow: () => ({ ...withEvents(), say: ["What is on my calendar tomorrow? Save tomorrow.csv with title and time (HH:MM), earliest first.", "tomorrow.csv: title, time as HH:MM of tomorrow's calendar events in order."], answer: (x, now) => file("tomorrow.csv", ["title", "time"], x.rows.filter((e) => at(e.start) - at(now) === DAY).sort((a, b) => (a.start < b.start ? -1 : 1)).map((e) => ({ ...e, time: e.start.slice(11, 16) }))) }),
  repeats: (d, r) => { const w = 1 + Math.floor(r() * 2); return { data: (q, now) => ({ rows: rowsFor(d, q, now, 3).map((z) => ({ [d.name]: z[d.name], first_day: z[d.date] })), until: day(at(now) + 45 * DAY) }), files: (x) => [csvOf(`${d.file}.csv`, x.rows)], fixed: "until", say: [(x) => `Every row of ${d.file}.csv repeats every ${w === 1 ? "week" : "2 weeks"} from first_day until ${x.until}. List each date in plan.csv with ${d.name} and date.`, (x) => `Expand ${d.file}.csv into plan.csv (${d.name}, date): one row each ${w === 1 ? "week" : "two weeks"} starting first_day, last possible day ${x.until}.`], answer: (x) => file("plan.csv", [d.name, "date"], x.rows.flatMap((q) => { const out = []; for (let t = at(q.first_day); t <= at(x.until); t += 7 * w * DAY) out.push({ ...q, date: day(t) }); return out; }), true) }; },
  lateBy: (d, r) => { const k = 5 + Math.floor(r() * 15); return { data: (q, now) => ({ rows: rowsFor(d, q, now, 6).map((z, i) => { const p = at(now) + (7 + i) * 3600_000; return { [d.name]: z[d.name], planned: iso(p), actual: iso(p + (Math.floor(q() * 60) - 10) * 60_000) }; }) }), files: (x) => [csvOf(`${d.file}.csv`, x.rows)], say: [`Which rows of ${d.file}.csv ran more than ${k} minutes late (actual against planned)? Save late.csv with ${d.name} and minutes_late.`, `late.csv: ${d.name}, minutes_late for rows where actual is over ${k} minutes after planned.`], answer: (x) => file("late.csv", [d.name, "minutes_late"], x.rows.map((q) => ({ ...q, minutes_late: (Date.parse(q.actual) - Date.parse(q.planned)) / 60000 })).filter((q) => q.minutes_late > k)) }; },
  // ---- actions
  tellLow: (d, r) => { const k = 25 + Math.floor(r() * 25); return { data: plainRows(d), files: () => [], services: (x) => [api(d.file, d.plural, "records", x.rows, `Your ${d.plural}.`), notify()], say: [`Notify me about each of my ${d.plural} with a ${d.num} under ${k}, with the text '<${d.name}> needs a look'.`, `For every one of the ${d.plural} whose ${d.num} is below ${k}, show a notification saying "<${d.name}> needs a look".`], answer: (x) => calls("notify.send", x.rows.filter((q) => q[d.num] < k).map((q) => ({ text: `${q[d.name]} needs a look` }))) }; },
  tellOnce: (d) => ({ data: plainRows(d), files: () => [], services: (x) => [api(d.file, d.plural, "records", x.rows, `Your ${d.plural}.`), notify()], schedule: true, say: [`Check my ${d.plural} every 30 minutes and notify me once about each one that is past its ${d.date} and still ${d.flags[0]}. Include the ${d.name}.`, `Every hour, alert me about ${d.plural} that have gone past ${d.date} while ${d.flags[0]}, only the first time for each, naming the ${d.name}.`], answer: (x, now) => calls("notify.send", x.rows.filter((q) => at(q[d.date]) < at(now) && q[d.flag] === d.flags[0]).map((q) => ({ text: `~${q[d.name]}` }))) }),
  drafts: (d) => ({ data: (r, now) => ({ rows: rowsFor(d, r, now).map((q) => ({ ...q, email: `${q[d.who].toLowerCase()}@post.test` })) }), files: (x) => [csvOf(`${d.file}.csv`, x.rows)], services: () => [mail([], { drafts: true })], say: [`Prepare a draft email for every row of ${d.file}.csv that is ${d.flags[0]}, to its email address, subject 'About your ${d.name}', and mention the ${d.name} in the body.`, `Draft (don't send) one email per ${d.flags[0]} row in ${d.file}.csv: to the email column, subject 'About your ${d.name}', body naming the ${d.name}.`], answer: (x) => calls("mail.draft", x.rows.filter((q) => q[d.flag] === d.flags[0]).map((q) => ({ to: q.email, subject: `About your ${d.name}`, body: `~${q[d.name]}` }))) }),
  book: (d) => ({ data: (r, now) => ({ rows: rowsFor(d, r, now, 4).map((q, i) => ({ [d.name]: q[d.name], begins: iso(at(now) + (2 + i) * DAY + (9 + i) * 3600_000), finishes: iso(at(now) + (2 + i) * DAY + (10 + i) * 3600_000) })) }), files: (x) => [csvOf(`${d.file}.csv`, x.rows)], services: () => [calendar([], { write: true })], say: [`Add every row of ${d.file}.csv to my calendar: ${d.name} as the title, from begins to finishes.`, `Put the ${d.plural} from ${d.file}.csv on my calendar, titled by ${d.name}, starting at begins and ending at finishes.`], answer: (x) => calls("calendar.create", x.rows.map((q) => ({ title: q[d.name], start: q.begins, end: q.finishes }))) }),
  postOne: (d) => ({ ...withCsv(d), services: () => [chat()], say: [`Post a single message to the team channel saying how many ${d.plural} in ${d.file}.csv are ${d.flags[0]}, as '<n> ${d.plural} are ${d.flags[0]}'.`, `Share one post in our team chat: '<n> ${d.plural} are ${d.flags[0]}', counting ${d.file}.csv.`], answer: (x) => calls("chat.post", [{ text: `${x.rows.filter((q) => q[d.flag] === d.flags[0]).length} ${d.plural} are ${d.flags[0]}` }]) }),
  setState: (d) => ({ data: (r, now) => ({ rows: rowsFor(d, r, now).map(({ [d.id]: id, ...q }) => ({ id, ...q })) }), files: () => [], services: (x) => [api(d.file, d.plural, "records", x.rows, `Your ${d.plural}.`, [d.flag])], say: [`Set ${d.flag} to ${d.flags[1]} for all of my ${d.plural} whose ${d.date} has passed and that are still ${d.flags[0]}.`, `Mark ${d.plural} as ${d.flags[1]} when they are ${d.flags[0]} and their ${d.date} is before today.`], answer: (x, now) => calls(`${d.file}.update`, x.rows.filter((q) => at(q[d.date]) < at(now) && q[d.flag] === d.flags[0]).map((q) => ({ id: q.id, [d.flag]: d.flags[1] }))) }),
  remind: () => ({ data: (r, now) => ({ rows: eventsFor(r, now) }), files: () => [], services: (x) => [calendar(x.rows), notify()], say: ["Show me a notification for every calendar event happening tomorrow, with its title and location.", "Notify me about tomorrow's calendar events, one notification each, giving title and location."], answer: (x, now) => calls("notify.send", x.rows.filter((e) => at(e.start) - at(now) === DAY).map((e) => ({ text: `~${e.title}` }))) }),
  next: (_, r) => { const k = [30, 60, 90, 120][Math.floor(r() * 4)]; return { data: (q, now) => ({ rows: eventsFor(q, now).map((e, i) => { const s = Date.parse(now) + (i * 37 - 40 + Math.floor(q() * 20)) * 60_000; return { ...e, start: iso(s), end: iso(s + 45 * 60_000) }; }) }), files: () => [], services: (x) => [calendar(x.rows), notify()], schedule: true, say: [`Every 5 minutes, notify me about calendar events that start within the next ${k} minutes, once per event, with the title.`, `Watch my calendar every 10 minutes and tell me once when an event is ${k} minutes away or less. Use its title.`], answer: (x, now) => calls("notify.send", x.rows.filter((e) => { const m = (Date.parse(e.start) - Date.parse(now)) / 60000; return m >= 0 && m <= k; }).map((e) => ({ text: `~${e.title}` }))) }; },
  chatEach: (d) => ({ ...withCsv(d), services: () => [chat()], say: [`Post one message per ${d.cat} to the team channel: '<${d.cat}>: <total>' where total is the summed ${d.num} from ${d.file}.csv.`, `For each ${d.cat} in ${d.file}.csv post '<${d.cat}>: <total>' to our team channel, total being all its ${d.num}.`], answer: (x) => calls("chat.post", group(x.rows, d.cat).map(([k, q]) => ({ text: `${k}: ${total(q, d.num)}` }))) }),
  tellTotal: (d) => ({ data: plainRows(d), files: () => [], services: (x) => [api(d.file, d.plural, "records", x.rows, `Your ${d.plural}.`), notify()], say: [`Send me one notification with the total ${d.num} of all my ${d.plural}.`, `Add up ${d.num} over my ${d.plural} and notify me with the figure, one notification.`], answer: (x) => calls("notify.send", [{ text: `~${total(x.rows, d.num)}` }]) }),
};

const names = Object.keys(F);
const tasks = [];
/** The right answer for any rows, by task: lets a test answer FORGE's questions the way a person would. */
export const truths = new Map();
names.forEach((family, fi) => {
  let made = 0;
  for (let v = 0; made < VARIATIONS && v < VARIATIONS * 30; v++) {
    const seed = 1000 * (fi + 1) + v;
    const r = rng(seed);
    const d = D[(v + fi) % D.length];
    const f = F[family](d, r);
    const nowOf = (k) => iso(Date.parse("2027-08-02T10:00:00Z") + Math.floor(rng(seed * 7 + k)() * 120) * DAY);
    const make = (k, fixed) => {
      const now = nowOf(k);
      const x = f.data(rng(seed * 31 + k), now);
      if (fixed) x[f.fixed] = fixed;
      return { now, files: f.files(x), connectors: f.services?.(x) ?? [], expect: f.answer(x, now), x };
    };
    const real = make(1);
    const probe = make(2, f.fixed ? real.x[f.fixed] : undefined);
    // An empty answer can't tell a right program from a wrong one.
    const size = (e) => (e.calls ? e.calls.length : e.files[0].rows ? e.files[0].rows.length - 1 : e.files[0].lines ? e.files[0].lines.length : Object.keys(e.files[0].value).length);
    if (!size(real.expect) || !size(probe.expect)) continue;
    const say = f.say[v % f.say.length];
    const { x, ...given } = real;
    const { x: _x, ...later } = probe;
    void _x;
    truths.set(`${family}-${String(made).padStart(2, "0")}`, (rows, now) => f.answer({ ...x, rows }, now));
    tasks.push({ id: `${family}-${String(made).padStart(2, "0")}`, family, category: real.connectors.length ? "service" : "file", phrasing: `p${v % f.say.length}`, request: typeof say === "function" ? say(x) : say, installed: [], ticks: [], repeatEvent: false, ...given, expect: { route: "SYNTHESIZE", ...given.expect, ...(f.schedule ? { schedule: true } : {}) }, probe: later });
    made++;
  }
  if (made < VARIATIONS) throw new Error(`${family}: only ${made} usable variations`);
});
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const text = tasks.map((t) => JSON.stringify(t)).join("\n") + "\n";
  writeFileSync(new URL("./tasks.jsonl", import.meta.url), text);
  writeFileSync(new URL("./manifest.json", import.meta.url), JSON.stringify({ tasks: tasks.length, families: names.length, variations: VARIATIONS, sha256: createHash("sha256").update(text).digest("hex"), purpose: "development of the candidate selector; never a published benchmark" }, null, 2) + "\n");
  console.log(`${tasks.length} tasks in ${names.length} families`);
}
