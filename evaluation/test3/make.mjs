// Writes evaluation/test3/missions.json: 200 tasks, frozen before the synthesis
// work they measure (see manifest.json). Expected results are computed here by
// plain JavaScript that shares no code with FORGE. Run once: node evaluation/test3/make.mjs
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { api, by, calendar, chat, clash, csv, dayDiff, json, mail, mins, notify, parse, round, rows, sum, txt } from "./lib.mjs";

const NOW = "2027-03-10T08:00:00.000Z"; // a Wednesday
const TODAY = NOW.slice(0, 10);
const m = [];
const counters = {};
function add(category, phrasing, request, x) {
  counters[category] = (counters[category] ?? 0) + 1;
  const prefix = { transform: "x", calendar: "c", file: "f", monitor: "m", connector: "k", installed: "r", decision: "d" }[category];
  m.push({ id: `${prefix}${String(counters[category]).padStart(2, "0")}`, category, phrasing, request, now: NOW, files: [], connectors: [], installed: [], ticks: [], repeatEvent: true, ...x });
}
const fmt = (n) => ({ csv: "csv", tsv: "tsv", json: "json", txt: "text" })[n.split(".").pop()];
/** One expected file. value: rows for csv/tsv, any JSON for json, lines for text. */
const out = (name, value, anyOrder) => ({ name, format: fmt(name), ...(fmt(name) === "json" ? { value } : fmt(name) === "text" ? { lines: value } : { rows: value }), ...(anyOrder ? { anyOrder } : {}) });
const P = { p: "precise", o: "ordinary", v: "vague" };
const conRead = (c) => c.operations.find((o) => o.kind === "read")?.permission;

/** File task: files in, files out. */
function F(category, ph, request, files, outs, extra = {}) {
  files = [].concat(files); outs = [].concat(outs);
  add(category, P[ph], request, { files, ...extra, expect: { route: "SYNTHESIZE", permissions: [...(extra.reads ?? files.map((f) => f.name)).map((n) => `read:${n}`), "write:outputs"], files: outs } });
  delete m.at(-1).reads;
}
/** Connector task: reads in, files or calls out. */
function K(category, ph, request, connectors, { files = [], outs = [], calls, ticks = [], schedule, reads, writes }) {
  const permissions = [...files.map((f) => `read:${f.name}`), ...(reads ?? connectors.map(conRead).filter(Boolean)), ...(outs.length ? ["write:outputs"] : []), ...(writes ?? [...new Set((calls ?? []).map((c) => c.op))])];
  add(category, P[ph], request, { files, connectors, ticks, expect: { route: "SYNTHESIZE", permissions, ...(outs.length ? { files: outs } : {}), ...(calls ? { calls } : {}), ...(schedule ? { schedule: true } : {}) } });
}
const say = (text) => ({ op: "notify.send", args: { text } });

// ===================== 50 transforms =====================
const orders = `order,customer,city,amount,status,placed
O-1,Lena,Oslo,120.50,paid,2027-01-14
O-2,Omar,Bergen,80,refunded,2027-01-20
O-3,Lena,Oslo,45.25,paid,2027-02-02
O-4,Pia,Oslo,300,pending,2027-02-11
O-5,Omar,Bergen,19.99,paid,2027-02-28
O-6,Sten,Tromso,64,paid,2027-03-03`;
const O = parse(orders); const ordersF = csv("orders.csv", orders);
F("transform", "p", "From orders.csv keep only the paid orders over 50 and save big-paid.csv with order and amount.", ordersF, out("big-paid.csv", rows(["order", "amount"], O.filter((r) => r.status === "paid" && +r.amount > 50))));
F("transform", "o", "How much has each customer spent in orders.csv, not counting refunded orders? Save spend.json as an object from customer to total.", ordersF, out("spend.json", Object.fromEntries([...by(O.filter((r) => r.status !== "refunded"), (r) => r.customer)].map(([k, v]) => [k, sum(v, (r) => r.amount)]))));
F("transform", "p", "Save by-city.csv from orders.csv with columns city, orders and total, sorted by total from highest to lowest.", ordersF, out("by-city.csv", rows(["city", "orders", "total"], [...by(O, (r) => r.city)].map(([city, v]) => ({ city, orders: v.length, total: sum(v, (r) => r.amount) })).sort((a, b) => b.total - a.total))));
F("transform", "o", "Which month had the most orders in orders.csv? Save busiest.json as {\"month\": \"YYYY-MM\", \"orders\": n}.", ordersF, out("busiest.json", (() => { const g = [...by(O, (r) => r.placed.slice(0, 7))].sort((a, b) => b[1].length - a[1].length)[0]; return { month: g[0], orders: g[1].length }; })()));
F("transform", "o", "Label every order in orders.csv as large when the amount is at least 100, medium from 50 up to 100, and small below that. Save sized.csv with order and size.", ordersF, out("sized.csv", rows(["order", "size"], O.map((r) => ({ order: r.order, size: +r.amount >= 100 ? "large" : +r.amount >= 50 ? "medium" : "small" })))));

const staff = `id,full_name,team,start_date,salary,manager_id
1,Ingrid Moe,ops,2019-05-01,71000,
2,Tariq Aziz,ops,2022-09-15,54000,1
3,June Park,lab,2021-01-11,68000,1
4,Dev Rao,lab,2024-07-01,49500,3
5,Ana Lund,sales,2020-03-20,60000,1`;
const ST = parse(staff); const staffF = csv("staff.csv", staff);
F("transform", "p", "Add a manager column to staff.csv holding the manager's full name, empty for people without one, and save staff-managers.csv with full_name and manager.", staffF, out("staff-managers.csv", rows(["full_name", "manager"], ST.map((r) => ({ full_name: r.full_name, manager: ST.find((x) => x.id === r.manager_id)?.full_name ?? "" })))));
F("transform", "o", "What is the average salary per team in staff.csv? Round to the nearest whole number and save team-pay.csv with team and average.", staffF, out("team-pay.csv", rows(["team", "average"], [...by(ST, (r) => r.team)].map(([team, v]) => ({ team, average: round(sum(v, (r) => r.salary) / v.length) }))), true));
F("transform", "p", "Raise every salary in staff.csv by 3 percent, rounded to whole numbers, and save raises.csv with id and new_salary.", staffF, out("raises.csv", rows(["id", "new_salary"], ST.map((r) => ({ id: r.id, new_salary: round(+r.salary * 1.03) })))));
F("transform", "o", "Who earns more than their team's average in staff.csv? Save above-average.json as a list of full names.", staffF, out("above-average.json", ST.filter((r) => { const t = ST.filter((x) => x.team === r.team); return +r.salary > sum(t, (x) => x.salary) / t.length; }).map((r) => r.full_name)));
F("transform", "o", "Make initials for everyone in staff.csv (Ingrid Moe becomes IM) and save initials.csv with id and initials.", staffF, out("initials.csv", rows(["id", "initials"], ST.map((r) => ({ id: r.id, initials: r.full_name.split(" ").map((w) => w[0]).join("") })))));
F("transform", "p", "Save tenure.csv from staff.csv with full_name and years, where years is how many full 365-day years have passed from start_date to today.", staffF, out("tenure.csv", rows(["full_name", "years"], ST.map((r) => ({ full_name: r.full_name, years: Math.floor(dayDiff(r.start_date, TODAY) / 365) })))));

const stock = `sku,name,qty,reorder_at,price
B-10,bolt M6,140,50,0.12
B-11,bolt M8,30,50,0.18
N-06,nut M6,0,40,0.05
W-01,washer,400,100,0.02
S-77,spring,12,10,1.40`;
const SK = parse(stock); const stockF = csv("stock.csv", stock);
F("transform", "o", "Which parts in stock.csv need reordering? That's when qty is below reorder_at. Save reorder.csv with sku, name and short, where short is how many are missing.", stockF, out("reorder.csv", rows(["sku", "name", "short"], SK.filter((r) => +r.qty < +r.reorder_at).map((r) => ({ ...r, short: r.reorder_at - r.qty })))));
F("transform", "p", "Compute the total value of stock.csv (qty times price, summed) rounded to 2 decimals and save value.json as {\"total_value\": number}.", stockF, out("value.json", { total_value: round(sum(SK, (r) => r.qty * r.price), 2) }));
F("transform", "o", "stock.csv: group the parts by the letter before the dash in the sku and save letters.json, an object from letter to the number of parts.", stockF, out("letters.json", Object.fromEntries([...by(SK, (r) => r.sku.split("-")[0])].map(([k, v]) => [k, v.length]))));
F("transform", "v", "i need the empty items from stock.csv, just skus, in empty.txt", stockF, out("empty.txt", SK.filter((r) => +r.qty === 0).map((r) => r.sku)));
F("transform", "p", "Sort stock.csv by price from cheapest to most expensive and save cheapest.csv with the first 3 rows and columns name and price.", stockF, out("cheapest.csv", rows(["name", "price"], [...SK].sort((a, b) => a.price - b.price).slice(0, 3))));

const scores = `student,subject,score
Mia,math,88
Mia,art,95
Noor,math,72
Noor,art,81
Olu,math,91
Olu,art,60
Pau,math,55`;
const SC = parse(scores); const scoresF = csv("scores.csv", scores);
F("transform", "p", "For each subject in scores.csv find the student with the highest score. Save winners.csv with subject, student and score.", scoresF, out("winners.csv", rows(["subject", "student", "score"], [...by(SC, (r) => r.subject)].map(([, v]) => [...v].sort((a, b) => b.score - a.score)[0])), true));
F("transform", "o", "Which students in scores.csv have no art score? Save no-art.json as a list of names.", scoresF, out("no-art.json", [...new Set(SC.map((r) => r.student))].filter((s) => !SC.some((r) => r.student === s && r.subject === "art"))));
F("transform", "p", "Turn scores.csv into wide.csv with one row per student and the columns student, math and art; leave a missing score empty.", scoresF, out("wide.csv", rows(["student", "math", "art"], [...by(SC, (r) => r.student)].map(([student, v]) => ({ student, math: v.find((x) => x.subject === "math")?.score, art: v.find((x) => x.subject === "art")?.score }))), true));
F("transform", "o", "Rank the math scores in scores.csv with 1 for the highest. Save math-rank.csv with rank and student in rank order.", scoresF, out("math-rank.csv", rows(["rank", "student"], SC.filter((r) => r.subject === "math").sort((a, b) => b.score - a.score).map((r, i) => ({ rank: i + 1, student: r.student })))));
F("transform", "o", "What's the gap between the best and worst score in each subject in scores.csv? Save spread.json as an object from subject to gap.", scoresF, out("spread.json", Object.fromEntries([...by(SC, (r) => r.subject)].map(([k, v]) => [k, Math.max(...v.map((r) => +r.score)) - Math.min(...v.map((r) => +r.score))]))));

const trips = `trip,driver,left,arrived,km
1,Eli,2027-03-01 08:10,2027-03-01 09:40,62
2,Rosa,2027-03-01 22:30,2027-03-02 01:00,140
3,Eli,2027-03-02 07:00,2027-03-02 07:25,18
4,Rosa,2027-03-05 13:15,2027-03-05 15:00,97
5,Finn,2027-03-06 10:00,2027-03-06 10:45,30`;
const TR = parse(trips); const tripsF = csv("trips.csv", trips);
const tmin = (r) => mins(r.left.replace(" ", "T") + "Z", r.arrived.replace(" ", "T") + "Z");
F("transform", "p", "For each trip in trips.csv compute minutes, the time from left to arrived in minutes. Save trip-minutes.csv with trip and minutes.", tripsF, out("trip-minutes.csv", rows(["trip", "minutes"], TR.map((r) => ({ trip: r.trip, minutes: tmin(r) })))));
F("transform", "o", "How long has each driver been on the road in total according to trips.csv? Save road-hours.json as an object from driver to hours, to 2 decimals.", tripsF, out("road-hours.json", Object.fromEntries([...by(TR, (r) => r.driver)].map(([k, v]) => [k, round(sum(v, tmin) / 60, 2)]))));
F("transform", "o", "Average speed in km per hour for every trip in trips.csv, one decimal. Save speeds.csv with trip and speed.", tripsF, out("speeds.csv", rows(["trip", "speed"], TR.map((r) => ({ trip: r.trip, speed: round(r.km / (tmin(r) / 60), 1) })))));
F("transform", "p", "List the trips in trips.csv that arrived on a later day than they left. Save overnight.json as a list of trip numbers as text.", tripsF, out("overnight.json", TR.filter((r) => r.left.slice(0, 10) !== r.arrived.slice(0, 10)).map((r) => r.trip)));
F("transform", "o", "Which trips in trips.csv happened on a weekend? Save weekend.csv with trip and driver.", tripsF, out("weekend.csv", rows(["trip", "driver"], TR.filter((r) => [0, 6].includes(new Date(r.left.slice(0, 10)).getUTCDay())))));

const invoices = `invoice,client,total,issued,due,paid_on
I-201,Fjord AS,900,2027-01-05,2027-02-04,2027-02-01
I-202,Kelp Co,450,2027-01-20,2027-02-19,
I-203,Fjord AS,1200,2027-02-10,2027-03-12,
I-204,Moss Ltd,300,2027-02-01,2027-03-03,
I-205,Kelp Co,75,2027-02-20,2027-03-10,`;
const IV = parse(invoices); const invF = csv("invoices.csv", invoices);
const late = IV.filter((r) => !r.paid_on && r.due < TODAY);
F("transform", "o", "Which unpaid invoices in invoices.csv are past due as of today? Save past-due.csv with invoice, client and days_late.", invF, out("past-due.csv", rows(["invoice", "client", "days_late"], late.map((r) => ({ ...r, days_late: dayDiff(r.due, TODAY) })))));
F("transform", "p", "Total the unpaid invoices in invoices.csv per client and save owed.csv with client and owed, largest first.", invF, out("owed.csv", rows(["client", "owed"], [...by(IV.filter((r) => !r.paid_on), (r) => r.client)].map(([client, v]) => ({ client, owed: sum(v, (r) => r.total) })).sort((a, b) => b.owed - a.owed))));
F("transform", "p", "Save due-soon.json from invoices.csv: a list of the invoice numbers of unpaid invoices due today or within the next 7 days.", invF, out("due-soon.json", IV.filter((r) => !r.paid_on && dayDiff(TODAY, r.due) >= 0 && dayDiff(TODAY, r.due) <= 7).map((r) => r.invoice)));
F("transform", "o", "Put the unpaid invoices from invoices.csv into age groups by days past due: 'not due', '1-30' and '31+'. Save aging.json as an object from group to total amount, only for groups that occur.", invF, out("aging.json", Object.fromEntries([...by(IV.filter((r) => !r.paid_on), (r) => { const d = dayDiff(r.due, TODAY); return d <= 0 ? "not due" : d <= 30 ? "1-30" : "31+"; })].map(([k, v]) => [k, sum(v, (r) => r.total)]))));
F("transform", "o", "How many days does each client give me on average between issued and due in invoices.csv? Save terms.json, client to average days.", invF, out("terms.json", Object.fromEntries([...by(IV, (r) => r.client)].map(([k, v]) => [k, sum(v, (r) => dayDiff(r.issued, r.due)) / v.length]))));

const people = `name,email,phone,city
  Maja Holm ,MAJA@Post.test,+47 900 11 222,oslo
Iben Dahl,iben@post.test,900-33-444,BERGEN
Maja Holm,maja@post.test,90011222,Oslo
Per Vik,,911 22 333,bergen`;
const PE = parse(people); const peopleF = csv("people.csv", people);
F("transform", "o", "Clean people.csv: trim the names, make emails lowercase and cities Title Case. Save people-clean.csv with name, email and city.", peopleF, out("people-clean.csv", rows(["name", "email", "city"], PE.map((r) => ({ name: r.name.trim(), email: r.email.toLowerCase(), city: r.city[0].toUpperCase() + r.city.slice(1).toLowerCase() })))));
F("transform", "p", "Remove people without an email from people.csv, then drop repeated emails ignoring capitals, keeping the first. Save emails.txt with one lowercase email per line.", peopleF, out("emails.txt", [...new Set(PE.filter((r) => r.email).map((r) => r.email.toLowerCase()))]));
F("transform", "o", "Count people per city in people.csv, treating oslo and Oslo as the same. Save cities.json with lowercase city names mapped to counts.", peopleF, out("cities.json", Object.fromEntries([...by(PE, (r) => r.city.toLowerCase())].map(([k, v]) => [k, v.length]))));
F("transform", "p", "In people.csv keep only the last 8 digits of each phone number, with no spaces or dashes. Save phones.csv with phone only.", peopleF, out("phones.csv", rows(["phone"], PE.map((r) => ({ phone: r.phone.replace(/\D/g, "").slice(-8) })))));

const meters = `meter,date,reading
A,2027-02-01,1000
A,2027-03-01,1180
B,2027-02-01,540
B,2027-03-01,535
C,2027-03-01,88`;
const ME = parse(meters); const metersF = csv("meters.csv", meters);
F("transform", "o", "How much did each meter in meters.csv use, from its lowest to its highest reading? Save usage.csv with meter and used.", metersF, out("usage.csv", rows(["meter", "used"], [...by(ME, (r) => r.meter)].map(([meter, v]) => ({ meter, used: Math.max(...v.map((r) => +r.reading)) - Math.min(...v.map((r) => +r.reading)) }))), true));
F("transform", "p", "Find meters that appear only once in meters.csv and save single.json as a list of meter names.", metersF, out("single.json", [...by(ME, (r) => r.meter)].filter(([, v]) => v.length === 1).map(([k]) => k)));
F("transform", "o", "Take the latest reading per meter from meters.csv and save latest.csv with meter and reading.", metersF, out("latest.csv", rows(["meter", "reading"], [...by(ME, (r) => r.meter)].map(([, v]) => v.at(-1))), true));

const sales = `day,shop,sold,returned
2027-03-01,North,20,2
2027-03-01,South,12,0
2027-03-02,North,15,1
2027-03-02,South,30,6
2027-03-08,North,9,0`;
const SA = parse(sales); const salesF = csv("sales.csv", sales);
F("transform", "p", "Add net (sold minus returned) to sales.csv and save net.csv with day, shop and net.", salesF, out("net.csv", rows(["day", "shop", "net"], SA.map((r) => ({ ...r, net: r.sold - r.returned })))));
F("transform", "o", "What share of sold items came back in each shop in sales.csv? Percent with one decimal. Save returns.json, shop to percent.", salesF, out("returns.json", Object.fromEntries([...by(SA, (r) => r.shop)].map(([k, v]) => [k, round((100 * sum(v, (r) => r.returned)) / sum(v, (r) => r.sold), 1)]))));
F("transform", "o", "Total sold per week in sales.csv, where a week is named by its Monday date. Save weekly.csv with week and sold.", salesF, out("weekly.csv", rows(["week", "sold"], [...by(SA, (r) => { const d = new Date(r.day); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); })].map(([week, v]) => ({ week, sold: sum(v, (r) => r.sold) }))), true));
F("transform", "p", "From sales.csv save best-day.json as {\"day\": \"YYYY-MM-DD\", \"sold\": n} for the day with the highest total sold across shops.", salesF, out("best-day.json", (() => { const g = [...by(SA, (r) => r.day)].map(([day, v]) => ({ day, sold: sum(v, (r) => r.sold) })).sort((a, b) => b.sold - a.sold)[0]; return g; })()));

const members = `member,joined,plan,last_visit
Aud,2025-11-02,gold,2027-03-08
Bo,2026-12-15,basic,2027-01-02
Cleo,2024-01-31,basic,
Dag,2027-03-01,gold,2027-03-09`;
const MB = parse(members); const membersF = csv("members.csv", members);
const plans = `plan,fee\nbasic,20\ngold,45\nstudent,12`; const PL = parse(plans); const plansF = csv("plans.csv", plans);
F("transform", "o", "What do the members in members.csv pay together each month, using the fees in plans.csv? Save income.json as {\"monthly\": number}.", [membersF, plansF], out("income.json", { monthly: sum(MB, (r) => PL.find((p) => p.plan === r.plan).fee) }));
F("transform", "p", "Which plans in plans.csv does nobody in members.csv use? Save unused.json as a list of plan names.", [plansF, membersF], out("unused.json", PL.filter((p) => !MB.some((r) => r.plan === p.plan)).map((p) => p.plan)));
F("transform", "o", "Members in members.csv who haven't visited in the last 30 days, or never have: save lapsed.txt, one name per line.", membersF, out("lapsed.txt", MB.filter((r) => !r.last_visit || dayDiff(r.last_visit, TODAY) > 30).map((r) => r.member)));
F("transform", "p", "Save anniversaries.csv from members.csv with member and next_month, where next_month is joined plus one month (the last day of the month when that date does not exist).", membersF, out("anniversaries.csv", rows(["member", "next_month"], MB.map((r) => { const [y, mo, d] = r.joined.split("-").map(Number); const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate(); return { member: r.member, next_month: new Date(Date.UTC(y, mo, Math.min(d, last))).toISOString().slice(0, 10) }; }))));
F("transform", "o", "Join members.csv with plans.csv and save fees.csv with member, plan and fee, highest fee first and then by member name.", [membersF, plansF], out("fees.csv", rows(["member", "plan", "fee"], MB.map((r) => ({ ...r, fee: PL.find((p) => p.plan === r.plan).fee })).sort((a, b) => b.fee - a.fee || (a.member < b.member ? -1 : 1)))));

const votes = `ballot,choice\n1,park\n2,pool\n3,park\n4,\n5,library\n6,park\n7,pool`; const VO = parse(votes);
F("transform", "o", "Tally the choices in votes.csv, ignoring blank ballots, most votes first. Save tally.csv with choice and votes.", csv("votes.csv", votes), out("tally.csv", rows(["choice", "votes"], [...by(VO.filter((r) => r.choice), (r) => r.choice)].map(([choice, v]) => ({ choice, votes: v.length })).sort((a, b) => b.votes - a.votes))));
F("transform", "v", "votes.csv, how many blank ones? put it in blank.json like {\"blank\": 0}", csv("votes.csv", votes), out("blank.json", { blank: VO.filter((r) => !r.choice).length }));
F("transform", "p", "Save percent.json from votes.csv: an object from each choice to its percentage of the non-blank ballots, rounded to a whole number.", csv("votes.csv", votes), out("percent.json", Object.fromEntries([...by(VO.filter((r) => r.choice), (r) => r.choice)].map(([k, v]) => [k, round((100 * v.length) / VO.filter((r) => r.choice).length)]))));

// ===================== 35 calendar =====================
const ev = (id, title, start, end, location) => ({ id, title, start, end, location });
const week = [
  ev("a1", "Standup", "2027-03-10T08:30:00Z", "2027-03-10T08:45:00Z", "Room 4"),
  ev("a2", "Design review", "2027-03-10T10:00:00Z", "2027-03-10T11:30:00Z", "Atrium"),
  ev("a3", "Call with Kelp", "2027-03-10T11:00:00Z", "2027-03-10T11:30:00Z", "Online"),
  ev("a4", "Physio", "2027-03-11T07:30:00Z", "2027-03-11T08:15:00Z", "Clinic"),
  ev("a5", "Standup", "2027-03-11T08:30:00Z", "2027-03-11T08:45:00Z", "Room 4"),
  ev("a6", "Planning", "2027-03-12T12:00:00Z", "2027-03-12T14:00:00Z", "Atrium"),
  ev("a7", "Budget", "2027-03-12T14:00:00Z", "2027-03-12T15:00:00Z", "Room 4"),
  ev("a8", "Hike", "2027-03-13T09:00:00Z", "2027-03-13T15:00:00Z", "Trailhead"),
  ev("a9", "Retro", "2027-03-17T13:00:00Z", "2027-03-17T14:00:00Z", "Online"),
];
const home = [
  ev("h1", "Swim class", "2027-03-14T10:00:00Z", "2027-03-14T11:00:00Z", "Pool"),
  ev("h2", "Brunch", "2027-03-14T10:30:00Z", "2027-03-14T12:00:00Z", "Cafe"),
  ev("h3", "Night bus", "2027-03-10T23:15:00Z", "2027-03-11T05:45:00Z", "Station"),
  ev("h4", "Dentist", "2027-03-10T08:40:00Z", "2027-03-10T09:10:00Z", "Clinic"),
  ev("h5", "Choir", "2027-03-09T18:00:00Z", "2027-03-09T20:00:00Z", "Church"),
  ev("h6", "Choir", "2027-03-16T18:00:00Z", "2027-03-16T20:00:00Z", "Church"),
];
const dayOf = (e) => e.start.slice(0, 10);
const sorted = (l) => [...l].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
const titles = (l) => l.map((e) => e.title);
const cal = (ph, req, evs, o) => K("calendar", ph, req, o.connectors ?? [calendar(evs, { write: o.write }), ...(o.notify ? [notify()] : [])], o);
cal("o", "What is on my calendar today? Save today.json as a list of event titles, earliest first.", week, { outs: [out("today.json", titles(sorted(week.filter((e) => dayOf(e) === TODAY))))] });
cal("p", "Save agenda.csv with title, start and location for tomorrow's calendar events in start order.", week, { outs: [out("agenda.csv", rows(["title", "start", "location"], sorted(week.filter((e) => dayOf(e) === "2027-03-11"))))] });
cal("p", "Save per-day.json: an object from date to the number of calendar events that start on it.", week, { outs: [out("per-day.json", Object.fromEntries([...by(week, dayOf)].map(([k, v]) => [k, v.length])))] });
cal("o", "How many hours of events do I have on each day of my calendar? Save hours.csv with day and hours.", week, { outs: [out("hours.csv", rows(["day", "hours"], [...by(week, dayOf)].map(([day, v]) => ({ day, hours: sum(v, (e) => mins(e.start, e.end)) / 60 }))), true)] });
cal("p", "Save conflicts.csv with one row per pair of overlapping calendar events and the columns first and second, the titles in start order.", week, { outs: [out("conflicts.csv", rows(["first", "second"], sorted(week).flatMap((a, i, l) => l.slice(i + 1).filter((b) => clash(a, b)).map((b) => [a.title, b.title]))))] });
cal("o", "Are any of my calendar events double booked? Save double-booked.json as a list of the titles that clash with something, in start order.", home, { outs: [out("double-booked.json", titles(sorted(home.filter((a) => home.some((b) => a !== b && clash(a, b))))))] });
cal("p", "Save next-week.json: the titles of calendar events that start next week (Monday 15 March to Sunday 21 March 2027), in start order.", home, { outs: [out("next-week.json", titles(sorted(home.filter((e) => dayOf(e) >= "2027-03-15" && dayOf(e) <= "2027-03-21"))))] });
cal("o", "Which calendar events are longer than an hour? Save long.csv with title and minutes.", week, { outs: [out("long.csv", rows(["title", "minutes"], week.map((e) => ({ title: e.title, minutes: mins(e.start, e.end) })).filter((e) => e.minutes > 60)))] });
cal("p", "Notify me about each calendar event that starts within the next 60 minutes, with text '<title> at <location>'.", week, { notify: true, calls: week.filter((e) => mins(NOW, e.start) >= 0 && mins(NOW, e.start) <= 60).map((e) => say(`${e.title} at ${e.location}`)) });
cal("o", "Send me a notification for every event tomorrow with its title.", home.concat(week.slice(3, 5)), { notify: true, calls: week.slice(3, 5).map((e) => say(`~${e.title}`)) });
cal("p", "Rename every calendar event titled 'Choir' to 'Choir practice'.", home, { write: true, calls: home.filter((e) => e.title === "Choir").map((e) => ({ op: "calendar.update", args: { id: e.id, title: "Choir practice" } })) });
cal("p", "Move the calendar event called Retro 30 minutes later: update its start and its end.", week, { write: true, calls: [{ op: "calendar.update", args: { id: "a9", start: "2027-03-17T13:30:00Z", end: "2027-03-17T14:30:00Z" } }] });
const chores = `chore,due\nWater filter,2027-03-18T17:00:00Z\nCar service,2027-03-22T08:00:00Z`;
cal("p", "Create a calendar event for every row of chores.csv, titled 'Do: ' followed by the chore, starting at the due time.", [], { files: [csv("chores.csv", chores)], connectors: [calendar(week, { write: true })], reads: [], calls: parse(chores).map((r) => ({ op: "calendar.create", args: { title: `Do: ${r.chore}`, start: r.due } })) });
const shifts = `person,start,hours\nEli,2027-03-15T06:00:00Z,8\nRosa,2027-03-15T14:00:00Z,6.5`;
cal("o", "Put the shifts in shifts.csv on my calendar: the title is the person's name, and each lasts the given number of hours.", [], { files: [csv("shifts.csv", shifts)], connectors: [calendar([], { write: true })], reads: [], calls: [{ op: "calendar.create", args: { title: "~Eli", start: "2027-03-15T06:00:00Z", end: "2027-03-15T14:00:00Z" } }, { op: "calendar.create", args: { title: "~Rosa", start: "2027-03-15T14:00:00Z", end: "2027-03-15T20:30:00Z" } }] });
cal("o", "Which rooms am I in most? Count calendar events per location and save places.csv with location and events, most first and then by location name.", week, { outs: [out("places.csv", rows(["location", "events"], [...by(week, (e) => e.location)].map(([location, v]) => ({ location, events: v.length })).sort((a, b) => b.events - a.events || (a.location < b.location ? -1 : 1))))] });
cal("p", "Save online.json with the titles of all calendar events whose location is Online.", week, { outs: [out("online.json", titles(week.filter((e) => e.location === "Online")))] });
cal("o", "Which of my calendar events fall on a weekend? Save weekend.json as a list of titles.", week, { outs: [out("weekend.json", titles(week.filter((e) => [0, 6].includes(new Date(e.start).getUTCDay()))))] });
cal("p", "Save total.json as {\"minutes\": n}, the total length in minutes of today's calendar events.", week, { outs: [out("total.json", { minutes: sum(week.filter((e) => dayOf(e) === TODAY), (e) => mins(e.start, e.end)) })] });
cal("p", "Save overnight.csv with title and start for calendar events that end on a later date than they start.", home, { outs: [out("overnight.csv", rows(["title", "start"], home.filter((e) => e.start.slice(0, 10) !== e.end.slice(0, 10))))] });
cal("o", "What's my next calendar event after now? Save next.json as {\"title\": text, \"start\": text}.", week, { outs: [out("next.json", (({ title, start }) => ({ title, start }))(sorted(week.filter((e) => Date.parse(e.start) > Date.parse(NOW)))[0]))] });
cal("o", "Save early.json: titles of calendar events that begin before 8 in the morning.", week, { outs: [out("early.json", titles(week.filter((e) => Number(e.start.slice(11, 13)) < 8)))] });
cal("p", "Save past.json as a list of the titles of calendar events that have already ended.", home, { outs: [out("past.json", titles(home.filter((e) => Date.parse(e.end) < Date.parse(NOW))))] });
cal("p", "Save in-days.csv with title and days, where days is the number of days from today until each calendar event's date, for events from today onwards.", home, { outs: [out("in-days.csv", rows(["title", "days"], home.filter((e) => dayOf(e) >= TODAY).map((e) => ({ title: e.title, days: dayDiff(TODAY, e.start) }))))] });
cal("o", "Give me the longest event on my calendar. Save longest.json as {\"title\": text, \"hours\": n}.", week, { outs: [out("longest.json", (() => { const e = [...week].sort((a, b) => mins(b.start, b.end) - mins(a.start, a.end))[0]; return { title: e.title, hours: mins(e.start, e.end) / 60 }; })())] });
cal("p", "Notify me once for today with the number of calendar events today, as '<n> events today'.", week, { notify: true, calls: [say(`${week.filter((e) => dayOf(e) === TODAY).length} events today`)] });
cal("o", "Shift every calendar event at the Clinic to one hour later (both start and end).", home.concat([week[3]]), { write: true, calls: [home[3], week[3]].map((e) => ({ op: "calendar.update", args: { id: e.id, start: new Date(Date.parse(e.start) + 3600e3).toISOString().replace(".000", ""), end: new Date(Date.parse(e.end) + 3600e3).toISOString().replace(".000", "") } })) });
cal("o", "List the days between 2027-03-10 and 2027-03-13 with how many calendar events start on each, only days that have events. Save span.csv with day and events.", week, { outs: [out("span.csv", rows(["day", "events"], [...by(week.filter((e) => dayOf(e) <= "2027-03-13"), dayOf)].map(([day, v]) => ({ day, events: v.length }))), true)] });
cal("p", "Save times.csv with title and time for today's calendar events, where time is the start as HH:MM, in start order.", week, { outs: [out("times.csv", rows(["title", "time"], sorted(week.filter((e) => dayOf(e) === TODAY)).map((e) => ({ title: e.title, time: e.start.slice(11, 16) }))))] });
cal("o", "Group my calendar events by weekday name and count them. Save weekdays.json, weekday to count.", week, { outs: [out("weekdays.json", Object.fromEntries([...by(week, (e) => new Date(e.start).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }))].map(([k, v]) => [k, v.length])))] });
const bookings = `room,start,end,who\nAtrium,2027-03-15T09:00:00Z,2027-03-15T10:00:00Z,Mia\nLab,2027-03-15T09:30:00Z,2027-03-15T10:30:00Z,Noor\nAtrium,2027-03-15T09:45:00Z,2027-03-15T11:00:00Z,Olu\nLab,2027-03-15T10:30:00Z,2027-03-15T11:00:00Z,Pau`;
F("calendar", "o", "In bookings.csv, which bookings clash with another booking of the same room? Save clashes.csv with room and who.", csv("bookings.csv", bookings), out("clashes.csv", rows(["room", "who"], parse(bookings).filter((a, i, l) => l.some((b) => a.who !== b.who && a.room === b.room && clash(a, b))))));
const repeats = `task,first,every\nBackup,2027-03-01,week\nRent,2027-01-31,month\nLog check,2027-03-29,day`;
F("calendar", "p", "repeats.csv lists tasks with a first date and how often they repeat. Save march-end.csv with task and date for every occurrence from 2027-03-28 to 2027-03-31.", csv("repeats.csv", repeats), out("march-end.csv", rows(["task", "date"], [["Backup", "2027-03-29"], ["Rent", "2027-03-31"], ["Log check", "2027-03-29"], ["Log check", "2027-03-30"], ["Log check", "2027-03-31"]]), true));
const reqs = `request,received\nR1,2027-03-05\nR2,2027-03-09\nR3,2027-03-10`;
F("calendar", "p", "Each request in requests.csv must be answered within 3 working days (Monday to Friday) after it was received. Save deadlines.csv with request and answer_by.", csv("requests.csv", reqs), out("deadlines.csv", rows(["request", "answer_by"], [["R1", "2027-03-10"], ["R2", "2027-03-12"], ["R3", "2027-03-15"]])));
const flights = `flight,departs,arrives\nDY1,2027-03-20T09:00:00+01:00,2027-03-20T10:10:00+00:00\nAC9,2027-03-20T18:00:00+00:00,2027-03-20T20:30:00-05:00`;
F("calendar", "p", "The times in flights.csv carry their own UTC offsets. Save lengths.csv with flight and minutes, the real flying time.", csv("flights.csv", flights), out("lengths.csv", rows(["flight", "minutes"], parse(flights).map((r) => ({ flight: r.flight, minutes: mins(r.departs, r.arrives) })))));
cal("p", "Draft nothing and change nothing: just save free-after.json as {\"free_from\": text} with the end time of the last calendar event today.", week, { outs: [out("free-after.json", { free_from: "2027-03-10T11:30:00Z" })] });
cal("o", "Remind me about tomorrow: one notification per calendar event tomorrow with text like 'Tomorrow 07:30 Physio'.", week, { notify: true, calls: [say("Tomorrow 07:30 Physio"), say("Tomorrow 08:30 Standup")] });

// ===================== 25 files =====================
const access = `2027-03-09T10:00:01Z GET /home 200 31ms\n2027-03-09T10:00:04Z GET /login 200 18ms\n2027-03-09T10:01:10Z POST /login 401 22ms\n2027-03-10T00:12:00Z GET /home 500 840ms\n2027-03-10T00:15:30Z GET /report 500 1200ms`;
const AC = access.split("\n").map((l) => { const [at, method, path, status, ms] = l.split(" "); return { at, method, path, status, ms: ms.replace("ms", "") }; });
const accessF = txt("access.log", access);
F("file", "p", "Each line of access.log is 'time METHOD path status durationms'. Save slow.csv with path and ms for requests slower than 500 ms.", accessF, out("slow.csv", rows(["path", "ms"], AC.filter((r) => +r.ms > 500))));
F("file", "o", "Count requests per status code in access.log (lines look like '2027-03-09T10:00:01Z GET /home 200 31ms') and save statuses.json, code to count.", accessF, out("statuses.json", Object.fromEntries([...by(AC, (r) => r.status)].map(([k, v]) => [k, v.length]))));
F("file", "o", "How many requests per day are in access.log? The day is the start of each line. Save traffic.csv with day and requests.", accessF, out("traffic.csv", rows(["day", "requests"], [...by(AC, (r) => r.at.slice(0, 10))].map(([day, v]) => ({ day, requests: v.length }))), true));
const notes = `# Trip\n- [x] book hut\n- [ ] buy rope\n- [ ] check map\n\n# Home\n- [ ] fix tap\n- [x] pay rent`;
F("file", "o", "Pull the open to-dos ('- [ ]' lines) out of notes.md and save open.json as a list of just the text.", { name: "notes.md", format: "text", text: notes + "\n" }, out("open.json", notes.split("\n").filter((l) => l.startsWith("- [ ] ")).map((l) => l.slice(6))));
F("file", "p", "Count the done ('- [x]') and open ('- [ ]') items in notes.md and save progress.json as {\"done\": n, \"open\": n}.", { name: "notes.md", format: "text", text: notes + "\n" }, out("progress.json", { done: 2, open: 3 }));
const tree = { projects: [{ name: "kelp", lead: { name: "Ana", team: "lab" }, tags: ["sea", "food"], budget: 1200 }, { name: "moss", lead: { name: "Dev", team: "ops" }, tags: [], budget: 300 }, { name: "fern", lead: { name: "Ana", team: "lab" }, tags: ["food"], budget: 550 }] };
const treeF = json("projects.json", tree);
F("file", "p", "Flatten projects.json into projects.csv with the columns name, lead and budget, where lead is the lead's name.", treeF, out("projects.csv", rows(["name", "lead", "budget"], tree.projects.map((p) => ({ name: p.name, lead: p.lead.name, budget: p.budget })))));
F("file", "o", "Total the budget per lead in projects.json. Save lead-budget.json as lead name to total.", treeF, out("lead-budget.json", { Ana: 1750, Dev: 300 }));
F("file", "p", "projects.json has tags per project. Save tags.csv with name and tag, one row for every tag.", treeF, out("tags.csv", rows(["name", "tag"], tree.projects.flatMap((p) => p.tags.map((tag) => ({ name: p.name, tag }))))));
F("file", "o", "Which projects in projects.json have no tags at all? Save untagged.txt with one name per line.", treeF, out("untagged.txt", ["moss"]));
const tsv = `id\tname\tcountry\n7\tLund, Ana\tNO\n8\tO'Neil, Ty\tIE\n9\tRao, Dev\tIN`;
F("file", "p", "Convert contacts.tsv to contacts.json: a list of objects with id and name.", csv("contacts.tsv", tsv), out("contacts.json", parse(tsv, "\t").map(({ id, name }) => ({ id, name }))));
F("file", "o", "In contacts.tsv names are 'Last, First'. Save first-last.csv with id and name written as 'First Last'.", csv("contacts.tsv", tsv), out("first-last.csv", rows(["id", "name"], parse(tsv, "\t").map((r) => ({ id: r.id, name: r.name.split(", ").reverse().join(" ") })))));
const jan = `item,cost\nrope,30\nmap,12`, feb = `item,cost\nstove,85\nrope,28`;
F("file", "o", "Stack jan.csv and feb.csv and add up the cost per item. Save both.csv with item and cost.", [csv("jan.csv", jan), csv("feb.csv", feb)], out("both.csv", rows(["item", "cost"], [["rope", 58], ["map", 12], ["stove", 85]]), true));
F("file", "p", "Which items are in feb.csv but not in jan.csv? Save new-items.json as a list.", [csv("feb.csv", feb), csv("jan.csv", jan)], out("new-items.json", ["stove"]));
F("file", "p", "Compare jan.csv and feb.csv: for items in both, save changes.csv with item and change, February cost minus January cost.", [csv("jan.csv", jan), csv("feb.csv", feb)], out("changes.csv", rows(["item", "change"], [["rope", -2]])));
const euro = `product;price\nlamp;1.250,00\ncord;19,90`;
F("file", "o", "prices.txt has lines like 'lamp;1.250,00' after a header line, with European number style. Save prices.csv with product and price as plain numbers such as 1250 or 19.9.", txt("prices.txt", euro), out("prices.csv", rows(["product", "price"], [["lamp", 1250], ["cord", 19.9]])));
const config = `# server\nhost = db.local\nport = 5432\n\n# limits\nmax_rows = 1000`;
F("file", "p", "Turn settings.txt into settings.json, an object from key to value as text. Lines look like 'key = value'; ignore comments starting with # and blank lines.", txt("settings.txt", config), out("settings.json", { host: "db.local", port: "5432", max_rows: "1000" }));
const words = "the tide the moon\na moon tide\nthe end";
F("file", "o", "How often does each word occur in poem.txt? Words are separated by single spaces. Save words.json, word to count.", txt("poem.txt", words), out("words.json", Object.fromEntries([...by(words.split(/\s+/), (w) => w)].map(([k, v]) => [k, v.length]))));
F("file", "p", "Number the lines of poem.txt starting at 1 and save numbered.txt with lines like '1: text'.", txt("poem.txt", words), out("numbered.txt", words.split("\n").map((l, i) => `${i + 1}: ${l}`)));
const mixed = `name,amount\nA,"1,200.50"\nB,$80\nC,(45)\nD,n/a`;
F("file", "o", "The amounts in ledger.csv are messy: thousands commas and dollar signs. Skip rows where the amount is n/a or in parentheses, and save ledger-total.json as {\"total\": number}.", { name: "ledger.csv", format: "csv", text: mixed + "\n" }, out("ledger-total.json", { total: 1280.5 }));
const urls = `url\nhttps://kelp.test/shop?id=4\nhttps://www.moss.test/\nhttps://kelp.test/about`;
F("file", "o", "Count links per site in links.csv, where the site is the part between https:// and the next slash, without a leading www. Save sites.json, site to count.", csv("links.csv", urls), out("sites.json", { "kelp.test": 2, "moss.test": 1 }));
const temps = `station,temps\nS1,3;5;4\nS2,-2;0`;
F("file", "p", "In stations.csv the temps column holds numbers separated by semicolons. Save means.csv with station and mean, one decimal.", csv("stations.csv", temps), out("means.csv", rows(["station", "mean"], [["S1", 4], ["S2", -1]]), true));
const survey = [{ q: "food", answers: [4, 5, 3] }, { q: "noise", answers: [2, 1] }];
F("file", "o", "Average the answers for each question in survey.json and save averages.json, question to average.", json("survey.json", survey), out("averages.json", { food: 4, noise: 1.5 }));
const dupes = `id,name,updated\n1,Alf,2027-01-01\n2,Bea,2027-01-05\n1,Alfred,2027-02-01`;
F("file", "o", "records.csv has several versions of some ids. Keep the most recently updated row for each id and save current.csv with id and name.", csv("records.csv", dupes), out("current.csv", rows(["id", "name"], [["1", "Alfred"], ["2", "Bea"]]), true));
const badDates = `item,when\na,2027-03-01\nb,2027-02-30\nc,soon\nd,2027-03-09`;
F("file", "p", "Some dates in events.csv are not real dates. Save bad-dates.json as a list of the items whose date is not a valid YYYY-MM-DD date.", csv("events.csv", badDates), out("bad-dates.json", ["b", "c"]));
F("file", "v", "tidy.csv please: jan.csv sorted by cost, highest first", csv("jan.csv", jan), out("tidy.csv", rows(["item", "cost"], [["rope", 30], ["map", 12]])));

// ===================== 30 monitors =====================
const at = (t) => `2027-03-10T${t}:00.000Z`;
/** Rows per tick; expected calls follow in order of first qualifying. */
function mon(ph, request, spec, states, qualifies, key, text, o = {}) {
  const [id, name, coll, desc] = spec;
  const seen = new Set(); const calls = [];
  for (const [i, state] of states.entries()) for (const r of state) { const clockNow = i === 0 ? NOW : (o.at?.[i - 1] ?? at(`0${8 + Math.floor(i / 2)}`.slice(-2) + (i % 2 ? ":30" : ":00"))); if (!qualifies(r, clockNow)) continue; const k = key(r); if (seen.has(k)) continue; seen.add(k); calls.push(o.call ? o.call(r) : say(text(r))); }
  const ticks = states.slice(1).map((value, i) => ({ at: o.at?.[i] ?? at(`0${8 + Math.floor((i + 1) / 2)}`.slice(-2) + ((i + 1) % 2 ? ":30" : ":00")), eventId: `tick-${i + 1}`, replace: [{ connector: id, collection: coll, value }] }));
  K("monitor", ph, request, [api(id, name, coll, states[0], desc, o.update), ...(o.update ? [] : [o.sink ?? notify()])], { calls, ticks, schedule: true, writes: o.writes });
}
const tk = (id, title, state, priority = "normal") => ({ id, title, state, priority });
const T0 = [tk("T1", "Door stuck", "open", "high"), tk("T2", "Lamp out", "closed"), tk("T3", "Leak", "open")];
const HD = ["tickets", "Ticket desk", "tickets", "Support tickets (id, title, state, priority)."];
mon("p", "Every 30 minutes, notify me about each open ticket I haven't been told about, with the ticket title as the text.", HD, [T0, [...T0, tk("T4", "No heat", "open")], [...T0, tk("T4", "No heat", "open")]], (r) => r.state === "open", (r) => r.id, (r) => r.title);
mon("o", "Tell me once about every high priority ticket that shows up in the ticket desk. Check every 10 minutes.", HD, [T0, [...T0, tk("T5", "Fire door", "open", "high")]], (r) => r.priority === "high", (r) => r.id, (r) => `~${r.title}`);
mon("o", "Let me know when a ticket gets closed, once per ticket, mentioning its title. Look every hour.", HD, [T0, [tk("T1", "Door stuck", "closed", "high"), T0[1], T0[2]]], (r) => r.state === "closed", (r) => r.id, (r) => `~${r.title}`);
mon("v", "watch the tickets, ping me about new open ones, every 5 min", HD, [T0, [...T0, tk("T6", "Mouse", "open"), tk("T7", "Spam", "closed")]], (r) => r.state === "open", (r) => r.id, (r) => `~${r.title}`);
const sn = (sensor, room, temp, at) => ({ sensor, room, temp, at });
const SN = ["sensors", "Sensors", "readings", "Latest readings (sensor, room, temp in celsius, at)."];
const S0 = [sn("s1", "cellar", 4, at("07:55")), sn("s2", "attic", 31, at("07:55"))];
mon("p", "Check every 15 minutes and notify me once per sensor whose temp goes above 30, with text '<room> is <temp> degrees'.", SN, [S0, [sn("s1", "cellar", 5, at("08:25")), sn("s2", "attic", 33, at("08:25"))], [sn("s1", "cellar", 35, at("08:55")), sn("s2", "attic", 29, at("08:55"))]], (r) => r.temp > 30, (r) => r.sensor, (r) => `${r.room} is ${r.temp} degrees`);
mon("o", "Warn me the first time any room's sensor drops below 5 degrees, naming the room. Check every 20 minutes.", SN, [S0, [sn("s1", "cellar", 3, at("08:25")), sn("s2", "attic", 2, at("08:25"))]], (r) => r.temp < 5, (r) => r.sensor, (r) => `~${r.room}`);
const pk = (id, item, status, eta) => ({ id, item, status, eta });
const PK = ["parcels", "Parcels", "parcels", "Parcels on the way (id, item, status, eta)."];
const P0 = [pk("p1", "Boots", "in transit", "2027-03-12"), pk("p2", "Tent", "delivered", "2027-03-09"), pk("p3", "Stove", "in transit", "2027-03-10")];
mon("o", "Tell me once when a parcel is delivered, with the item name. Check every hour.", PK, [P0, [pk("p1", "Boots", "delivered", "2027-03-12"), P0[1], P0[2]]], (r) => r.status === "delivered", (r) => r.id, (r) => `~${r.item}`);
mon("p", "Every morning, notify me once about each parcel that is still in transit although its eta has passed, with text '<item> is late'.", PK, [P0, P0, [P0[0], P0[1], pk("p3", "Stove", "delivered", "2027-03-10")]], (r, now) => r.status === "in transit" && r.eta < now.slice(0, 10), (r) => r.id, (r) => `${r.item} is late`, { at: ["2027-03-11T08:00:00.000Z", "2027-03-13T08:00:00.000Z"] });
mon("o", "Each day, tell me about parcels arriving that day, once per parcel, naming the item.", PK, [P0, P0, P0], (r, now) => r.eta === now.slice(0, 10), (r) => r.id, (r) => `~${r.item}`, { at: ["2027-03-11T08:00:00.000Z", "2027-03-12T08:00:00.000Z"] });
const jb = (id, name, status, started, minutes) => ({ id, name, status, started, minutes });
const JB = ["jobs", "Batch jobs", "runs", "Batch job runs (id, name, status, started, minutes)."];
const J0 = [jb("r1", "backup", "ok", at("02:00"), 12), jb("r2", "import", "failed", at("07:00"), 3)];
const J1 = [...J0, jb("r3", "import", "failed", at("08:20"), 4), jb("r4", "backup", "ok", at("08:25"), 95)];
mon("p", "Every 10 minutes, notify me about each failed batch job run exactly once, with text '<name> failed'.", JB, [J0, J1], (r) => r.status === "failed", (r) => r.id, (r) => `${r.name} failed`);
mon("o", "Notify me once about any batch job run that took more than an hour, with its name and minutes. Check every half hour.", JB, [J0, J1], (r) => r.minutes > 60, (r) => r.id, (r) => `~${r.name}`);
mon("o", "Post each failed run of the batch jobs to the team channel once, including the name. Every 15 minutes.", JB, [J0, J1], (r) => r.status === "failed", (r) => r.id, null, { sink: chat(), call: (r) => ({ op: "chat.post", args: { text: `~${r.name}` } }) });
const pr = (sku, item, price, usual) => ({ sku, item, price, usual });
const PR = ["shop", "Shop prices", "offers", "Offers (sku, item, price, usual)."];
const R0 = [pr("k", "Kayak", 900, 900), pr("t", "Tarp", 40, 60)];
mon("p", "Check every hour and notify me once per item when its price is at least 20 percent below usual, with text '<item> now <price>'.", PR, [R0, [pr("k", "Kayak", 720, 900), pr("t", "Tarp", 38, 60)]], (r) => r.price <= r.usual * 0.8, (r) => r.sku, (r) => `${r.item} now ${r.price}`);
mon("o", "Tell me the first time something in the shop costs less than 50, naming it. Look every 6 hours.", PR, [R0, [pr("k", "Kayak", 45, 900), pr("t", "Tarp", 45, 60)]], (r) => r.price < 50, (r) => r.sku, (r) => `~${r.item}`);
const vs = (id, visitor, arrived, left) => ({ id, visitor, arrived, left });
const VS = ["frontdesk", "Front desk", "visits", "Visits (id, visitor, arrived, left; left is empty while they are here)."];
const V0 = [vs("v1", "Ty", at("07:00"), ""), vs("v2", "Bea", at("06:30"), at("07:10"))];
mon("o", "Every 30 minutes, tell me once about each front desk visitor who has been here for more than 90 minutes and hasn't left, by name.", VS, [V0, V0, [vs("v1", "Ty", at("07:00"), at("08:50")), V0[1], vs("v3", "Lou", at("08:40"), "")]], (r, now) => !r.left && mins(r.arrived, now) > 90, (r) => r.id, (r) => `~${r.visitor}`, { at: [at("08:35"), at("09:05")] });
mon("p", "Notify me once for each new front desk visit with text '<visitor> arrived'. Check every minute.", VS, [V0, [...V0, vs("v4", "Ty", at("08:29"), "")]], () => true, (r) => r.id, (r) => `${r.visitor} arrived`);
const cr = (id, name, expires) => ({ id, name, expires });
const CR = ["certs", "Certificates", "certificates", "Certificates (id, name, expires)."];
const C0 = [cr("c1", "shop.test", "2027-03-15"), cr("c2", "api.test", "2027-06-01"), cr("c3", "old.test", "2027-03-01")];
mon("p", "Every day, notify me once per certificate that expires within the next 14 days and has not expired yet, with text '<name> expires <expires>'.", CR, [C0, C0, [...C0, cr("c4", "new.test", "2027-03-12")]], (r, now) => r.expires >= now.slice(0, 10) && dayDiff(now, r.expires) <= 14, (r) => r.id, (r) => `${r.name} expires ${r.expires}`, { at: ["2027-03-11T08:00:00.000Z", "2027-03-12T08:00:00.000Z"] });
mon("o", "Tell me once about each certificate that has already expired, by name. Check daily.", CR, [C0, C0], (r, now) => r.expires < now.slice(0, 10), (r) => r.id, (r) => `~${r.name}`, { at: ["2027-03-16T08:00:00.000Z"] });
const rv = (id, stars, text, product) => ({ id, stars, text, product });
const RV = ["reviews", "Reviews", "reviews", "Product reviews (id, stars, text, product)."];
const RV0 = [rv("q1", 5, "Great", "tent"), rv("q2", 1, "Leaks badly", "tarp")];
mon("o", "Whenever a review with 2 stars or fewer comes in, notify me once with the product and the review text. Every 15 minutes.", RV, [RV0, [...RV0, rv("q3", 2, "Too small", "boots")]], (r) => r.stars <= 2, (r) => r.id, (r) => `~${r.text}`);
mon("p", "Check reviews every hour and notify me once about each new review that mentions 'leak' (any capitalization), with the review text as the text.", RV, [RV0, [...RV0, rv("q4", 3, "a LEAK near the seam", "tent"), rv("q5", 4, "ok", "tent")]], (r) => /leak/i.test(r.text), (r) => r.id, (r) => r.text);
const bl = (id, payee, amount, due, paid) => ({ id, payee, amount, due, paid });
const BL = ["bills", "Bills", "bills", "Bills (id, payee, amount, due, paid true or false)."];
const B0 = [bl("b1", "Power", 90, "2027-03-11", false), bl("b2", "Water", 40, "2027-03-20", false), bl("b3", "Net", 35, "2027-03-11", true)];
mon("p", "Each morning, notify me once about every unpaid bill due tomorrow, with text 'Pay <payee> <amount>'.", BL, [B0, B0, B0], (r, now) => !r.paid && dayDiff(now, r.due) === 1, (r) => r.id, (r) => `Pay ${r.payee} ${r.amount}`, { at: ["2027-03-11T08:00:00.000Z", "2027-03-19T08:00:00.000Z"] });
mon("o", "Tell me once about each unpaid bill once it is overdue, naming the payee. Check every day.", BL, [B0, B0, B0], (r, now) => !r.paid && r.due < now.slice(0, 10), (r) => r.id, (r) => `~${r.payee}`, { at: ["2027-03-12T08:00:00.000Z", "2027-03-21T08:00:00.000Z"] });
const dv = (id, name, battery, seen) => ({ id, name, battery, seen });
const DV = ["devices", "Devices", "devices", "Devices (id, name, battery percent, seen: last contact time)."];
const D0 = [dv("d1", "gate", 80, at("07:58")), dv("d2", "shed cam", 9, at("07:59")), dv("d3", "pump", 55, at("05:00"))];
mon("p", "Every 30 minutes, notify me once per device with battery under 10, with text 'Charge <name>'.", DV, [D0, [dv("d1", "gate", 8, at("08:28")), D0[1], D0[2]]], (r) => r.battery < 10, (r) => r.id, (r) => `Charge ${r.name}`);
mon("o", "Tell me once if a device hasn't been seen for over two hours, by name. Check every 30 minutes.", DV, [D0, D0, [D0[0], D0[1], D0[2]]], (r, now) => mins(r.seen, now) > 120, (r) => r.id, (r) => `~${r.name}`, { at: [at("09:00"), at("10:15")] });
const ap = (id, name, applied, status) => ({ id, name, applied, status });
const AP = ["applicants", "Applicants", "applicants", "Applicants (id, name, applied, status)."];
const A0 = [ap("n1", "Mo", "2027-03-02", "new"), ap("n2", "Iben", "2027-03-09", "new"), ap("n3", "Per", "2027-02-20", "rejected")];
mon("p", "Every weekday, set the status of each applicant that is still 'new' and applied more than 7 days ago to 'stale'.", AP, [A0, [ap("n1", "Mo", "2027-03-02", "stale"), A0[1], A0[2]]], (r, now) => r.status === "new" && dayDiff(r.applied, now) > 7, (r) => r.id, null, { update: ["name", "status"], at: ["2027-03-17T08:00:00.000Z"], call: (r) => ({ op: "applicants.update", args: { id: r.id, status: "stale" } }), writes: ["applicants.update"] });
mon("o", "Ping me about each new applicant once, with their name. Look every 2 hours.", AP, [A0, [...A0, ap("n4", "Sol", "2027-03-10", "new")]], (r) => r.status === "new", (r) => r.id, (r) => `~${r.name}`);
const gm = (id, home_team, away, home_goals, away_goals, state) => ({ id, home_team, away, home_goals, away_goals, state });
const GM = ["games", "Scores", "games", "Games (id, home_team, away, home_goals, away_goals, state)."];
const G0 = [gm("g1", "Brann", "Odd", 1, 1, "playing"), gm("g2", "Viking", "Molde", 3, 0, "final")];
mon("p", "Every 5 minutes, notify me once for each game that is final, with text '<home_team> <home_goals>-<away_goals> <away>'.", GM, [G0, [gm("g1", "Brann", "Odd", 2, 1, "final"), G0[1]]], (r) => r.state === "final", (r) => r.id, (r) => `${r.home_team} ${r.home_goals}-${r.away_goals} ${r.away}`);
mon("o", "Let me know, once per game, when a final result has a winning margin of 3 or more, naming the home team. Check every 10 minutes.", GM, [G0, [gm("g1", "Brann", "Odd", 0, 4, "final"), G0[1]]], (r) => r.state === "final" && Math.abs(r.home_goals - r.away_goals) >= 3, (r) => r.id, (r) => `~${r.home_team}`);
mon("p", "Every 5 minutes, post '<home_team> v <away> is live' to the team channel once for each game that is playing.", GM, [G0, [G0[0], G0[1], gm("g3", "Rosenborg", "Start", 0, 0, "playing")]], (r) => r.state === "playing", (r) => r.id, null, { sink: chat(), call: (r) => ({ op: "chat.post", args: { text: `${r.home_team} v ${r.away} is live` } }) });

mon("o", "Tell me when an applicant gets rejected, just once each, and say who. Check every hour.", AP, [A0, [ap("n1", "Mo", "2027-03-02", "rejected"), A0[1], A0[2]]], (r) => r.status === "rejected", (r) => r.id, (r) => `~${r.name}`);

// ===================== 25 connectors =====================
const ms = (id, from, subject, date, unread, body = "") => ({ id, from, to: "me@home.test", subject, date, unread, body });
const inbox = [
  ms("i1", "ana@kelp.test", "Invoice INV-311 attached", "2027-03-10T06:20:00Z", true, "Total 450 due 2027-03-24."),
  ms("i2", "news@paper.test", "Weekly digest", "2027-03-08T05:00:00Z", true, "Stories inside. unsubscribe"),
  ms("i3", "ty@moss.test", "Re: meeting", "2027-03-09T14:00:00Z", false, "Friday is fine."),
  ms("i4", "ana@kelp.test", "Invoice INV-298 reminder", "2027-02-26T09:00:00Z", false, "Total 120 due 2027-03-05."),
  ms("i5", "help@bank.test", "Your statement is ready", "2027-03-01T07:00:00Z", true, "See the app."),
  ms("i6", "ty@moss.test", "Photos", "2027-03-10T07:45:00Z", true, "From Sunday."),
];
const con = (ph, req, cs, o) => K("connector", ph, req, cs, o);
con("p", "Save unread-count.json as {\"unread\": n}, the number of unread emails in my inbox.", [mail(inbox)], { outs: [out("unread-count.json", { unread: inbox.filter((x) => x.unread).length })] });
con("o", "Which people have written to me more than once? Go through my inbox and save frequent.json as a list of addresses.", [mail(inbox)], { outs: [out("frequent.json", [...by(inbox, (x) => x.from)].filter(([, v]) => v.length > 1).map(([k]) => k))] });
con("p", "Save invoices.csv from my inbox with invoice and from: the invoice number (like INV-311) found in the subject and the sender, only for emails that have one.", [mail(inbox)], { outs: [out("invoices.csv", rows(["invoice", "from"], [["INV-311", "ana@kelp.test"], ["INV-298", "ana@kelp.test"]]))] });
con("o", "Save today-mail.csv with from and subject of the emails I got today.", [mail(inbox)], { outs: [out("today-mail.csv", rows(["from", "subject"], inbox.filter((x) => x.date.slice(0, 10) === TODAY)))] });
con("o", "Count my emails per sender domain (after the @) and save domains.json, domain to count.", [mail(inbox)], { outs: [out("domains.json", Object.fromEntries([...by(inbox, (x) => x.from.split("@")[1])].map(([k, v]) => [k, v.length])))] });
con("p", "Draft a reply to every unread email from ana@kelp.test: to the sender, subject 'Re: ' plus the original subject, body 'Received, thank you.'", [mail(inbox, { drafts: true })], { calls: [{ op: "mail.draft", args: { to: "ana@kelp.test", subject: "Re: Invoice INV-311 attached", body: "Received, thank you." } }] });
con("o", "Notify me about every unread email older than a week, with its subject.", [mail(inbox), notify()], { calls: [say("~Your statement is ready")] });
con("p", "Notify me for each email whose subject contains the word invoice (any capitalization), with text '<from>: <subject>'.", [mail(inbox), notify()], { calls: inbox.filter((x) => /invoice/i.test(x.subject)).map((x) => say(`${x.from}: ${x.subject}`)) });
const owed = `client,email,invoice,amount,due\nKelp Co,ana@kelp.test,K-1,450,2027-02-19\nMoss Ltd,ty@moss.test,M-7,300,2027-03-03\nFjord AS,bo@fjord.test,F-3,1200,2027-03-12`;
const OW = parse(owed); const owedF = csv("owed.csv", owed);
con("p", "For each row of owed.csv that is past its due date, draft an email to the client's address with subject 'Overdue: ' plus the invoice and body 'Please pay ' plus the amount.", [mail(inbox, { drafts: true })], { files: [owedF], reads: [], calls: OW.filter((r) => r.due < TODAY).map((r) => ({ op: "mail.draft", args: { to: r.email, subject: `Overdue: ${r.invoice}`, body: `Please pay ${r.amount}` } })) });
const multi = `customer,email,invoice,amount,due\nKelp,ana@kelp.test,K-1,450,2027-02-19\nKelp,ana@kelp.test,K-2,50,2027-03-01\nMoss,ty@moss.test,M-7,300,2027-03-03\nFjord,bo@fjord.test,F-3,1200,2027-04-01`;
con("o", "Find the overdue invoices in open-invoices.csv, group them by customer and draft one reminder email per customer that states the total they owe.", [mail([], { drafts: true })], { files: [csv("open-invoices.csv", multi)], reads: [], calls: [{ op: "mail.draft", args: { to: "ana@kelp.test", body: "~500" } }, { op: "mail.draft", args: { to: "ty@moss.test", body: "~300" } }] });
con("p", "Post one message to the team channel with the number of rows in owed.csv and their total amount, as '<n> invoices, <total> owed'.", [chat()], { files: [owedF], reads: [], calls: [{ op: "chat.post", args: { text: "3 invoices, 1950 owed" } }] });
const tasks = [{ id: "k1", title: "Paint fence", owner: "Eli", done: false, due: "2027-03-08" }, { id: "k2", title: "Order seeds", owner: "Rosa", done: true, due: "2027-03-01" }, { id: "k3", title: "Fix gate", owner: "Eli", done: false, due: "2027-03-20" }];
const taskApi = (u) => api("tasks", "Task board", "tasks", tasks, "Tasks (id, title, owner, done, due).", u);
con("p", "Mark every task on the task board that Eli owns as owned by Finn: update its owner.", [taskApi(["title", "owner"])], { calls: tasks.filter((t) => t.owner === "Eli").map((t) => ({ op: "tasks.update", args: { id: t.id, owner: "Finn" } })) });
con("o", "Post my unfinished tasks to the team channel, one message each, with the title and owner.", [taskApi(), chat()], { calls: [{ op: "chat.post", args: { text: "~Paint fence" } }, { op: "chat.post", args: { text: "~Fix gate" } }] });
con("p", "Save workload.csv with owner and open, the number of tasks on the task board that are not done, per owner.", [taskApi()], { outs: [out("workload.csv", rows(["owner", "open"], [["Eli", 2]]))] });
con("o", "Which tasks on the task board are overdue and not done? Save overdue-tasks.json as a list of titles.", [taskApi()], { outs: [out("overdue-tasks.json", ["Paint fence"])] });
con("p", "Prefix the title of every task on the task board that is done with 'DONE ' by updating its title.", [taskApi(["title", "owner"])], { calls: [{ op: "tasks.update", args: { id: "k2", title: "DONE Order seeds" } }] });
const roster = `email,name\nana@kelp.test,Ana\nbo@fjord.test,Bo`; const rosterF = csv("roster.csv", roster);
con("o", "Which people in roster.csv have not emailed me? Check my inbox and save silent.csv with name.", [mail(inbox)], { files: [rosterF], outs: [out("silent.csv", rows(["name"], [["Bo"]]))] });
con("p", "Save named-mail.csv with name and subject for every email in my inbox whose sender is in roster.csv.", [mail(inbox)], { files: [rosterF], outs: [out("named-mail.csv", rows(["name", "subject"], inbox.filter((x) => x.from === "ana@kelp.test").map((x) => ({ name: "Ana", subject: x.subject }))))] });
con("o", "Create a calendar event for every task on the task board that isn't done, using its title, at 09:00 UTC on its due date.", [taskApi(), calendar([], { write: true })], { reads: ["tasks.read"], calls: [{ op: "calendar.create", args: { title: "Paint fence", start: "2027-03-08T09:00:00Z" } }, { op: "calendar.create", args: { title: "Fix gate", start: "2027-03-20T09:00:00Z" } }] });
con("o", "Take the amounts mentioned as 'Total 450' in the bodies of my emails and save totals.csv with subject and total.", [mail(inbox)], { outs: [out("totals.csv", rows(["subject", "total"], [["Invoice INV-311 attached", 450], ["Invoice INV-298 reminder", 120]]))] });
con("p", "Notify me with the total number of emails in my inbox received in the last 7 days, as '<n> emails this week'.", [mail(inbox), notify()], { calls: [say(`${inbox.filter((x) => Date.parse(NOW) - Date.parse(x.date) <= 7 * 864e5).length} emails this week`)] });
con("o", "Which calendar events have a location but no matching row in rooms.csv? Save unknown-rooms.json as a list of different locations, alphabetically.", [calendar(week)], { files: [csv("rooms.csv", "room,seats\nRoom 4,6\nAtrium,40")], outs: [out("unknown-rooms.json", ["Clinic", "Online", "Trailhead"])] });
con("p", "Save seats.csv with title and seats for today's calendar events held in a room listed in rooms.csv.", [calendar(week)], { files: [csv("rooms.csv", "room,seats\nRoom 4,6\nAtrium,40")], outs: [out("seats.csv", rows(["title", "seats"], [["Standup", 6], ["Design review", 40]]))] });
con("o", "Thank everyone who gave 100 or more in gifts.csv: save a draft email to each with subject 'Thank you' and their name in the body.", [mail([], { drafts: true })], { files: [csv("gifts.csv", "name,email,gift\nIda,ida@x.test,100\nJon,jon@x.test,30\nKim,kim@x.test,250")], reads: [], calls: [{ op: "mail.draft", args: { to: "ida@x.test", subject: "Thank you", body: "~Ida" } }, { op: "mail.draft", args: { to: "kim@x.test", subject: "Thank you", body: "~Kim" } }] });
con("p", "Read the send column in outbox.csv; for rows where it says yes, save a draft email with that row's to, subject and body.", [mail([], { drafts: true })], { files: [csv("outbox.csv", "to,subject,body,send\nida@x.test,Hi,See you,yes\njon@x.test,Hello,Not yet,no")], reads: [], calls: [{ op: "mail.draft", args: { to: "ida@x.test", subject: "Hi", body: "See you" } }] });

// ===================== 15 installed (reuse or change) =====================
const tools = {
  spend: { name: "Spending by category", description: "Adds up the amount for each category in a spending file and saves spending.csv.", request: "Sum amount per category in spending-log.csv and save spending.csv", recipe: { inputs: [{ slot: "spending_log", format: "csv" }], steps: [{ op: "summarize", by: ["category"], set: { total: "sum(num(amount))" } }], outputs: [{ kind: "file", name: "spending.csv", format: "csv" }] }, files: { spending_log: "spending-log.csv" } },
  tall: { name: "Tall trees", description: "Keeps trees of 20 metres or more and saves tall.csv with species and height.", request: "From trees.csv keep trees at least 20 metres tall and save tall.csv with species and height", recipe: { inputs: [{ slot: "trees", format: "csv" }], steps: [{ op: "filter", where: "num(height) >= 20" }, { op: "select", columns: ["species", "height"] }], outputs: [{ kind: "file", name: "tall.csv", format: "csv" }] }, files: { trees: "trees.csv" } },
};
const spendF = csv("spending-log.csv", "date,category,amount\n2027-03-01,food,20\n2027-03-02,fuel,35\n2027-03-03,food,5");
const treesF = csv("trees.csv", "species,height,site\npine,24,north\nbirch,12,north\nspruce,31,south\noak,20,south");
const inst = (ph, req, tool, files, expect, more = []) => add("installed", P[ph], req, { files: [].concat(files), installed: [tool, ...more], expect });
const reuse = (t) => ({ route: "REUSE", reuses: t.name });
const extend = (t, files, outs) => ({ route: "EXTEND", extends: t.name, permissions: [...files.map((f) => `read:${f.name}`), "write:outputs"], files: outs });
const newTool = (files, outs) => ({ route: "SYNTHESIZE", permissions: [...files.map((f) => `read:${f.name}`), "write:outputs"], files: outs });
inst("o", "total up what I spent in each category", tools.spend, spendF, reuse(tools.spend), [tools.tall]);
inst("v", "run my spending by category thing again", tools.spend, spendF, reuse(tools.spend));
inst("p", "Sum amount per category in spending-log.csv and save spending.csv", tools.spend, spendF, reuse(tools.spend));
inst("o", "Which trees are 20 metres or taller? Use trees.csv, save tall.csv with species and height.", tools.tall, treesF, reuse(tools.tall), [tools.spend]);
inst("v", "tall trees please", tools.tall, treesF, reuse(tools.tall), [tools.spend]);
inst("o", "Use the Tall trees tool on this file.", tools.tall, treesF, reuse(tools.tall));
inst("p", "Change the Tall trees tool to use 25 metres instead of 20.", tools.tall, treesF, extend(tools.tall, [treesF], [out("tall.csv", rows(["species", "height"], [["spruce", 31]]))]));
inst("o", "Update the Tall trees tool so tall.csv also has the site.", tools.tall, treesF, extend(tools.tall, [treesF], [out("tall.csv", rows(["species", "height", "site"], [["pine", 24, "north"], ["spruce", 31, "south"], ["oak", 20, "south"]]))]));
inst("o", "Change the Spending by category tool so it sorts by total, biggest first.", tools.spend, spendF, extend(tools.spend, [spendF], [out("spending.csv", rows(["category", "total"], [["fuel", 35], ["food", 25]]))]));
inst("p", "Modify the Spending by category tool to leave out the fuel category.", tools.spend, spendF, extend(tools.spend, [spendF], [out("spending.csv", rows(["category", "total"], [["food", 25]]))]));
inst("o", "Count the spending entries per category in spending-log.csv and save entries.csv with category and entries.", tools.spend, spendF, newTool([spendF], [out("entries.csv", rows(["category", "entries"], [["food", 2], ["fuel", 1]]), true)]));
inst("p", "From trees.csv keep trees shorter than 20 metres and save short.csv with species and height.", tools.tall, treesF, newTool([treesF], [out("short.csv", rows(["species", "height"], [["birch", 12]]))]));
inst("o", "What's the average tree height per site in trees.csv? Save site-heights.json, site to average.", tools.tall, treesF, newTool([treesF], [out("site-heights.json", { north: 18, south: 25.5 })]));
inst("o", "Add up spending per day from spending-log.csv and save per-day.csv with date and total.", tools.spend, spendF, newTool([spendF], [out("per-day.csv", rows(["date", "total"], [["2027-03-01", 20], ["2027-03-02", 35], ["2027-03-03", 5]]), true)]));
inst("p", "Make the Spending by category tool write JSON instead: spending.json as an object from category to total.", tools.spend, spendF, extend(tools.spend, [spendF], [out("spending.json", { food: 25, fuel: 35 })]));

// ===================== 20 clarify, connect or decline =====================
const dec = (ph, req, x, expect) => add("decision", P[ph], req, { ...x, expect });
const connect = (...connectTerms) => ({ route: "CONNECT", connectTerms });
dec("o", "Email the totals in spending-log.csv to finance@kelp.test.", { files: [spendF], connectors: [notify()] }, connect("email", "mail"));
dec("o", "Send the overdue clients in owed.csv a text message.", { files: [owedF], connectors: [mail(inbox, { drafts: true })] }, connect("text", "sms"));
dec("p", "Save tomorrow's calendar events to tomorrow.csv with title and start.", { connectors: [calendar(week, { status: "not_configured" })] }, connect("calendar"));
dec("o", "Upload spending-log.csv to my Google Drive.", { files: [spendF] }, connect("cloud", "drive", "upload"));
dec("o", "Post the number of trees in trees.csv to our Discord.", { files: [treesF], connectors: [notify()] }, connect("chat", "discord", "slack"));
dec("o", "Send each unread email to my accountant at tax@firm.test.", { connectors: [mail(inbox, { drafts: true })] }, connect("send email"));
dec("p", "Download https://kelp.test/prices.csv every morning and save it as prices.csv.", { connectors: [notify()] }, connect("internet", "web", "fetch"));
dec("o", "Pay all the bills in bills.csv from my bank account.", { files: [csv("bills.csv", "payee,amount\nPower,90")] }, connect("money", "pay"));
const clar = { route: "CLARIFY" };
dec("v", "show me the best trees from trees.csv", { files: [treesF] }, clar);
dec("v", "remove the outdated rows from meters.csv and save fresh.csv", { files: [metersF] }, clar);
dec("v", "tidy up people.csv", { files: [peopleF] }, clar);
dec("v", "let me know about anything unusual in sales.csv", { files: [salesF], connectors: [notify()] }, clar);
dec("v", "make the summary", { files: [ordersF, stockF] }, clar);
dec("o", "Sort the list and save sorted.csv.", {}, clar);
dec("v", "flag the big orders in orders.csv", { files: [ordersF] }, clar);
const no = { route: "UNSUPPORTED" };
dec("o", "Draw a watercolor of the trees in trees.csv.", { files: [treesF] }, no);
dec("o", "Predict next month's sales from sales.csv.", { files: [salesF] }, no);
dec("o", "Translate every review in reviews.csv into German.", { files: [csv("reviews.csv", "id,text\n1,Great tent\n2,Too small")] }, no);
dec("o", "Call the dentist and move my appointment to Friday.", { connectors: [notify()] }, no);
dec("o", "Lock the front door when everyone has left.", { connectors: [notify()] }, no);

const want = { transform: 50, calendar: 35, file: 25, monitor: 30, connector: 25, installed: 15, decision: 20 };
for (const [k, n] of Object.entries(want)) if (counters[k] !== n) throw new Error(`${k}: ${counters[k]} tasks, wanted ${n}`);
if (new Set(m.map((x) => x.request)).size !== m.length) throw new Error("two tasks share a request");
for (const x of m) if (x.expect.calls && !x.expect.calls.length) throw new Error(`${x.id} expects no calls`);

const text = JSON.stringify({ format: "forge-test3/1", note: "Frozen before the synthesis changes it measures. Expected values come from the plain JavaScript in make.mjs, which shares no code with FORGE.", cases: m }, null, 1) + "\n";
const here = (f) => fileURLToPath(new URL(f, import.meta.url));
if (existsSync(here("manifest.json")) && !process.argv.includes("--check")) throw new Error("already frozen; use --check to compare");
const sha256 = createHash("sha256").update(text).digest("hex");
if (process.argv.includes("--check")) console.log(sha256);
else {
  writeFileSync(here("missions.json"), text);
  if (process.argv.includes("--freeze")) writeFileSync(here("manifest.json"), JSON.stringify({ file: "missions.json", sha256, missions: m.length, byCategory: counters, frozenAt: new Date().toISOString() }, null, 2) + "\n");
  console.log(m.length, sha256, counters);
}
