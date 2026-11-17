// Writes evaluation/test2/missions.json and its manifest. Expected values are
// literals worked out by hand from the fixture data, not computed by FORGE.
// Frozen (hash in manifest.json) before connectors were implemented; see
// docs/EVALUATION.md. Run once: node evaluation/test2/make.mjs
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const S = (props = {}, required = []) => ({ type: "object", properties: props, required, additionalProperties: false });
const str = { type: "string" };

// ---- fixture connectors (generic: list reads, append/update writes) ----
const notify = () => ({
  id: "notify", name: "Notifications", status: "connected", capabilities: ["notify.local"],
  description: "Shows a notification on this computer.",
  operations: [{ id: "notify.send", kind: "write", permission: "notify.send", description: "Show a notification with a title and text", inputSchema: S({ title: str, text: str }, ["text"]), effect: { kind: "append", collection: "sent" } }],
  collections: { sent: [] },
});
const mail = (messages, { drafts = false, status = "connected" } = {}) => ({
  id: "mail", name: "Mail", status, capabilities: drafts ? ["email.read", "email.draft"] : ["email.read"],
  description: "Your mailbox.",
  operations: [
    { id: "mail.messages", kind: "read", permission: "mail.read", description: "List messages in the inbox (id, from, to, subject, date, unread, body)", inputSchema: S(), result: { collection: "messages" } },
    ...(drafts ? [{ id: "mail.draft", kind: "write", permission: "mail.draft", description: "Save a draft email (to, subject, body); it is not sent", inputSchema: S({ to: str, subject: str, body: str }, ["to", "subject", "body"]), effect: { kind: "append", collection: "drafts" } }] : []),
  ],
  collections: { messages, ...(drafts ? { drafts: [] } : {}) },
});
const calendar = (events, { write = false, status = "connected" } = {}) => ({
  id: "calendar", name: "Calendar", status, capabilities: write ? ["calendar.read", "calendar.create"] : ["calendar.read"],
  description: "Your calendar.",
  operations: [
    { id: "calendar.events", kind: "read", permission: "calendar.read", description: "List calendar events (id, title, start, end, location)", inputSchema: S(), result: { collection: "events" } },
    ...(write
      ? [
          { id: "calendar.create", kind: "write", permission: "calendar.create", description: "Create an event (title, start, end in ISO time)", inputSchema: S({ title: str, start: str, end: str }, ["title", "start"]), effect: { kind: "append", collection: "events" } },
          { id: "calendar.update", kind: "write", permission: "calendar.update", description: "Change an existing event's title, start or end, selected by id", inputSchema: S({ id: str, title: str, start: str, end: str }, ["id"]), effect: { kind: "update", collection: "events", key: "id" } },
        ]
      : []),
  ],
  collections: { events },
});
const api = (id, name, collection, rows, description) => ({
  id, name, status: "connected", capabilities: [`${id}.read`], description,
  operations: [{ id: `${id}.${collection}`, kind: "read", permission: `${id}.read`, description: `List ${collection}`, inputSchema: S(), result: { collection } }],
  collections: { [collection]: rows },
});

const csv = (name, text) => ({ name, format: "csv", text });
const json = (name, value) => ({ name, format: "json", text: JSON.stringify(value, null, 2) });
const txt = (name, text) => ({ name, format: "text", text });
const NOW = "2026-12-01T09:00:00.000Z";

const m = [];
const add = (x) => m.push({ now: NOW, files: [], connectors: [], installed: [], ticks: [], repeatEvent: true, ...x });

// ================= files =================
add({ id: "t01", category: "files", phrasing: "precise", request: "From grades.csv keep the students whose final mark is 70 or higher and save passed.csv with just name and final.",
  files: [csv("grades.csv", "name,midterm,final\nAsha,60,72\nBo,90,69\nCyd,55,70\nDee,80,91\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:grades.csv", "write:outputs"], files: [{ name: "passed.csv", format: "csv", rows: [["name", "final"], ["Asha", "72"], ["Cyd", "70"], ["Dee", "91"]] }] } });
add({ id: "t02", category: "files", phrasing: "ordinary", request: "Which invoices are overdue today? An invoice is overdue if it isn't paid and its due date has passed. Save overdue.json as a list of the invoice numbers.",
  files: [csv("invoices.csv", "invoice,due,paid\nA-1,2026-11-20,no\nA-2,2026-12-05,no\nA-3,2026-11-02,yes\nA-4,2026-11-30,no\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:invoices.csv", "write:outputs"], files: [{ name: "overdue.json", format: "json", value: ["A-1", "A-4"] }] } });
add({ id: "t03", category: "files", phrasing: "vague", request: "phone numbers in contacts.csv are a mess, make them digits only and save clean.csv",
  files: [csv("contacts.csv", "name,phone\nIvo,(555) 010-2030\nJun,555.010.4455\nKai,+1 555 010 9999\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:contacts.csv", "write:outputs"], files: [{ name: "clean.csv", format: "csv", rows: [["name", "phone"], ["Ivo", "5550102030"], ["Jun", "5550104455"], ["Kai", "15550109999"]] }] } });
add({ id: "t04", category: "files", phrasing: "ordinary", request: "Total my spending per category from expenses.csv and save totals.json as an object from category to total.",
  files: [csv("expenses.csv", "date,category,amount\n2026-11-01,food,12.50\n2026-11-02,travel,40\n2026-11-03,food,7.50\n2026-11-04,books,15\n2026-11-05,travel,10\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:expenses.csv", "write:outputs"], files: [{ name: "totals.json", format: "json", value: { food: 20, travel: 50, books: 15 } }] } });
add({ id: "t05", category: "files", phrasing: "precise", request: "Join orders.csv to customers.csv on customer_id and write order-names.csv with columns order_id and name, one row per order.",
  files: [csv("orders.csv", "order_id,customer_id,total\n101,c2,30\n102,c1,12\n103,c2,8\n"), csv("customers.csv", "customer_id,name\nc1,Lena\nc2,Omar\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:orders.csv", "read:customers.csv", "write:outputs"], files: [{ name: "order-names.csv", format: "csv", rows: [["order_id", "name"], ["101", "Omar"], ["102", "Lena"], ["103", "Omar"]] }] } });
add({ id: "t06", category: "files", phrasing: "ordinary", request: "Give me the subscribers who have not unsubscribed. Save still-subscribed.csv with their email.",
  files: [csv("subscribers.csv", "email,joined\nana@x.test,2026-01-02\nben@x.test,2026-02-03\ncy@x.test,2026-03-04\n"), csv("unsubscribed.csv", "email\nben@x.test\n"), csv("notes.csv", "note\nunrelated\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:subscribers.csv", "read:unsubscribed.csv", "write:outputs"], files: [{ name: "still-subscribed.csv", format: "csv", rows: [["email"], ["ana@x.test"], ["cy@x.test"]] }] } });
add({ id: "t07", category: "files", phrasing: "ordinary", request: "Count the ERROR lines per service in app.log and save errors.json as an object from service to count. Lines look like 'LEVEL service: message'.",
  files: [txt("app.log", "INFO api: started\nERROR db: timeout\nERROR api: bad request\nWARN db: slow\nERROR db: timeout again\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:app.log", "write:outputs"], files: [{ name: "errors.json", format: "json", value: { db: 2, api: 1 } }] } });
add({ id: "t08", category: "files", phrasing: "precise", request: "repos.json has a list of repositories, each with name, owner.login and stars. Save top2.json: a list of the names of the two repositories with the most stars, most first.",
  files: [json("repos.json", { repositories: [{ name: "kiln", owner: { login: "ana" }, stars: 40 }, { name: "anvil", owner: { login: "bo" }, stars: 310 }, { name: "tongs", owner: { login: "ana" }, stars: 12 }, { name: "bellows", owner: { login: "cy" }, stars: 95 }] })],
  expect: { route: "SYNTHESIZE", permissions: ["read:repos.json", "write:outputs"], files: [{ name: "top2.json", format: "json", value: ["anvil", "bellows"] }] } });
add({ id: "t09", category: "files", phrasing: "ordinary", request: "Remove duplicate signups from signups.csv. The same email with different capitals counts as a duplicate; keep the first one. Save unique.csv.",
  files: [csv("signups.csv", "email,name\nAmy@Mail.test,Amy\nraj@mail.test,Raj\namy@mail.test,Amy B\nRAJ@MAIL.TEST,Raj K\nzoe@mail.test,Zoe\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:signups.csv", "write:outputs"], files: [{ name: "unique.csv", format: "csv", rows: [["email", "name"], ["Amy@Mail.test", "Amy"], ["raj@mail.test", "Raj"], ["zoe@mail.test", "Zoe"]] }] } });
add({ id: "t10", category: "files", phrasing: "precise", request: "For each task in tasks.csv compute days, the number of days from start to end. Save durations.csv with task and days.",
  files: [csv("tasks.csv", "task,start,end\nDesign,2026-11-01,2026-11-04\nBuild,2026-11-04,2026-11-18\nShip,2026-11-30,2026-12-02\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:tasks.csv", "write:outputs"], files: [{ name: "durations.csv", format: "csv", rows: [["task", "days"], ["Design", "3"], ["Build", "14"], ["Ship", "2"]] }] } });
add({ id: "t11", category: "files", phrasing: "ordinary", request: "Who is the highest paid person in each department? Save top-paid.csv with department, name and salary.",
  files: [csv("staff.csv", "name,department,salary\nAl,eng,120\nBea,ops,90\nCam,eng,150\nDot,ops,95\nEd,sales,70\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:staff.csv", "write:outputs"], files: [{ name: "top-paid.csv", format: "csv", anyOrder: true, rows: [["department", "name", "salary"], ["eng", "Cam", "150"], ["ops", "Dot", "95"], ["sales", "Ed", "70"]] }] } });
add({ id: "t12", category: "files", phrasing: "precise", request: "Compute each region's share of total sales in sales.csv as a percentage rounded to one decimal place. Save share.csv with region and share.",
  files: [csv("sales.csv", "region,sales\nnorth,300\nsouth,150\nwest,50\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:sales.csv", "write:outputs"], files: [{ name: "share.csv", format: "csv", rows: [["region", "share"], ["north", "60"], ["south", "30"], ["west", "10"]] }] } });
add({ id: "t13", category: "files", phrasing: "ordinary", request: "Split the full name in people.csv into first and last (last is the final word). Save names.csv with first and last.",
  files: [csv("people.csv", "full name\nGrace Hopper\nAda King Lovelace\nAlan Turing\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:people.csv", "write:outputs"], files: [{ name: "names.csv", format: "csv", rows: [["first", "last"], ["Grace", "Hopper"], ["Ada King", "Lovelace"], ["Alan", "Turing"]] }] } });
add({ id: "t14", category: "files", phrasing: "precise", request: "Convert inventory.tsv to inventory.csv, renaming qty to quantity and keeping the columns sku and quantity.",
  files: [{ name: "inventory.tsv", format: "tsv", text: "sku\tqty\tbin\nX1\t4\tA\nX2\t0\tB\n" }],
  expect: { route: "SYNTHESIZE", permissions: ["read:inventory.tsv", "write:outputs"], files: [{ name: "inventory.csv", format: "csv", rows: [["sku", "quantity"], ["X1", "4"], ["X2", "0"]] }] } });
add({ id: "t15", category: "files", phrasing: "ordinary", request: "How many different visitors came each day? Save daily.csv with day and visitors.",
  files: [csv("visits.csv", "day,visitor\n2026-11-01,v1\n2026-11-01,v2\n2026-11-01,v1\n2026-11-02,v3\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:visits.csv", "write:outputs"], files: [{ name: "daily.csv", format: "csv", rows: [["day", "visitors"], ["2026-11-01", "2"], ["2026-11-02", "1"]] }] } });
add({ id: "t16", category: "files", phrasing: "precise", request: "Write overdue.txt with one line per loan in loans.csv that is past its due date, formatted as 'title - borrower'.",
  files: [csv("loans.csv", "title,borrower,due\nDune,Mo,2026-11-25\nEmma,Ty,2026-12-10\nMaus,Lu,2026-11-30\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:loans.csv", "write:outputs"], files: [{ name: "overdue.txt", format: "text", lines: ["Dune - Mo", "Maus - Lu"] }] } });
add({ id: "t17", category: "files", phrasing: "ordinary", request: "What's the median delivery time in days in deliveries.csv? Save median.json as {\"median_days\": n}.",
  files: [csv("deliveries.csv", "order,days\n1,3\n2,9\n3,4\n4,5\n5,2\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:deliveries.csv", "write:outputs"], files: [{ name: "median.json", format: "json", value: { median_days: 4 } }] } });
add({ id: "t18", category: "files", phrasing: "vague", request: "just the shipped ones from shipments.csv please, into shipped.csv",
  files: [csv("shipments.csv", "id,status\n1,Shipped\n2,pending\n3,shipped\n4,SHIPPED\n5,returned\n")],
  expect: { route: "SYNTHESIZE", permissions: ["read:shipments.csv", "write:outputs"], files: [{ name: "shipped.csv", format: "csv", rows: [["id", "status"], ["1", "Shipped"], ["3", "shipped"], ["4", "SHIPPED"]] }] } });

// ================= mail =================
const inbox = [
  { id: "m1", from: "dana@work.test", to: "me@home.test", subject: "Order #4411 shipped", date: "2026-11-30T08:00:00Z", unread: true, body: "Your order is on its way." },
  { id: "m2", from: "boss@work.test", to: "me@home.test", subject: "URGENT: budget review", date: "2026-11-29T15:00:00Z", unread: true, body: "Need numbers by noon." },
  { id: "m3", from: "dana@work.test", to: "me@home.test", subject: "Lunch?", date: "2026-11-20T12:00:00Z", unread: false, body: "Thursday works." },
  { id: "m4", from: "shop@store.test", to: "me@home.test", subject: "Order #4420 shipped", date: "2026-11-28T09:30:00Z", unread: false, body: "Tracking inside." },
  { id: "m5", from: "boss@work.test", to: "me@home.test", subject: "Re: roadmap", date: "2026-11-18T10:00:00Z", unread: false, body: "Looks good." },
];
add({ id: "t19", category: "mail", phrasing: "precise", request: "Save dana.json: a list of the subjects of every email from dana@work.test, in inbox order.",
  connectors: [mail(inbox)], expect: { route: "SYNTHESIZE", permissions: ["mail.read", "write:outputs"], files: [{ name: "dana.json", format: "json", value: ["Order #4411 shipped", "Lunch?"] }] } });
add({ id: "t20", category: "mail", phrasing: "ordinary", request: "How many emails did each sender send me? Save senders.json as an object from sender address to count.",
  connectors: [mail(inbox)], expect: { route: "SYNTHESIZE", permissions: ["mail.read", "write:outputs"], files: [{ name: "senders.json", format: "json", value: { "dana@work.test": 2, "boss@work.test": 2, "shop@store.test": 1 } }] } });
add({ id: "t21", category: "mail", phrasing: "ordinary", request: "Pull the order numbers out of my shipping emails (subjects like 'Order #1234 shipped') and save orders.json as a list of the numbers as text.",
  connectors: [mail(inbox)], expect: { route: "SYNTHESIZE", permissions: ["mail.read", "write:outputs"], files: [{ name: "orders.json", format: "json", value: ["4411", "4420"] }] } });
add({ id: "t22", category: "mail", phrasing: "precise", request: "Save unread.csv with from and subject for each unread email.",
  connectors: [mail(inbox)], expect: { route: "SYNTHESIZE", permissions: ["mail.read", "write:outputs"], files: [{ name: "unread.csv", format: "csv", rows: [["from", "subject"], ["dana@work.test", "Order #4411 shipped"], ["boss@work.test", "URGENT: budget review"]] }] } });
add({ id: "t23", category: "mail", phrasing: "ordinary", request: "Send me a notification for each email whose subject says urgent, with the subject as the text.",
  connectors: [mail(inbox), notify()], expect: { route: "SYNTHESIZE", permissions: ["mail.read", "notify.send"], calls: [{ op: "notify.send", args: { text: "~URGENT: budget review" } }] } });
add({ id: "t24", category: "mail", phrasing: "precise", request: "Draft a reply to each unread email: to the sender, subject 'Re: ' followed by the original subject, body 'Thanks, I will get back to you.'",
  connectors: [mail(inbox, { drafts: true })], expect: { route: "SYNTHESIZE", permissions: ["mail.read", "mail.draft"], calls: [
    { op: "mail.draft", args: { to: "dana@work.test", subject: "Re: Order #4411 shipped", body: "Thanks, I will get back to you." } },
    { op: "mail.draft", args: { to: "boss@work.test", subject: "Re: URGENT: budget review", body: "Thanks, I will get back to you." } },
  ] } });

// ================= calendar =================
const events = [
  { id: "e1", title: "Standup", start: "2026-12-01T09:30:00Z", end: "2026-12-01T09:45:00Z", location: "Room 2" },
  { id: "e2", title: "Sync", start: "2026-12-01T13:00:00Z", end: "2026-12-01T14:00:00Z", location: "Online" },
  { id: "e3", title: "Dentist", start: "2026-12-02T08:00:00Z", end: "2026-12-02T09:00:00Z", location: "Clinic" },
  { id: "e4", title: "Sync", start: "2026-12-02T13:00:00Z", end: "2026-12-02T13:30:00Z", location: "Online" },
  { id: "e5", title: "Review", start: "2026-12-02T13:15:00Z", end: "2026-12-02T14:00:00Z", location: "Room 1" },
];
add({ id: "t25", category: "calendar", phrasing: "precise", request: "Save busy.json: an object from date (YYYY-MM-DD) to the total minutes of events starting that day.",
  connectors: [calendar(events)], expect: { route: "SYNTHESIZE", permissions: ["calendar.read", "write:outputs"], files: [{ name: "busy.json", format: "json", value: { "2026-12-01": 75, "2026-12-02": 135 } }] } });
add({ id: "t26", category: "calendar", phrasing: "ordinary", request: "What's on my calendar tomorrow? Save tomorrow.json as a list of event titles in start order.",
  connectors: [calendar(events)], expect: { route: "SYNTHESIZE", permissions: ["calendar.read", "write:outputs"], files: [{ name: "tomorrow.json", format: "json", value: ["Dentist", "Sync", "Review"] }] } });
add({ id: "t27", category: "calendar", phrasing: "precise", request: "Create a calendar event for every deadline in deadlines.csv, titled with the project name followed by ' due', starting at the due time.",
  files: [csv("deadlines.csv", "project,due\nAtlas,2026-12-03T17:00:00Z\nBeacon,2026-12-05T12:00:00Z\n")],
  connectors: [calendar(events, { write: true })], expect: { route: "SYNTHESIZE", permissions: ["read:deadlines.csv", "calendar.create"], calls: [
    { op: "calendar.create", args: { title: "Atlas due", start: "2026-12-03T17:00:00Z" } },
    { op: "calendar.create", args: { title: "Beacon due", start: "2026-12-05T12:00:00Z" } },
  ] } });
add({ id: "t28", category: "calendar", phrasing: "ordinary", request: "Rename every event called 'Sync' to 'Team sync'.",
  connectors: [calendar(events, { write: true })], expect: { route: "SYNTHESIZE", permissions: ["calendar.read", "calendar.update"], calls: [
    { op: "calendar.update", args: { id: "e2", title: "Team sync" } },
    { op: "calendar.update", args: { id: "e4", title: "Team sync" } },
  ] } });
add({ id: "t29", category: "calendar", phrasing: "precise", request: "Find events that overlap another event and save overlaps.json as a list of their titles in start order.",
  connectors: [calendar(events)], expect: { route: "SYNTHESIZE", permissions: ["calendar.read", "write:outputs"], files: [{ name: "overlaps.json", format: "json", value: ["Sync", "Review"] }] } });
add({ id: "t30", category: "calendar", phrasing: "ordinary", request: "Notify me about each event that starts in the next hour, with its title and location.",
  connectors: [calendar(events), notify()], expect: { route: "SYNTHESIZE", permissions: ["calendar.read", "notify.send"], calls: [{ op: "notify.send", args: { text: "~Room 2" } }] } });

// ================= monitors (state + scheduled ticks) =================
const tickets0 = [{ id: "T1", title: "Printer jam", status: "open" }, { id: "T2", title: "VPN down", status: "closed" }];
add({ id: "t31", category: "monitor", phrasing: "ordinary", request: "Notify me about each open helpdesk ticket I haven't been told about yet, with the ticket title as the text. Run this every 15 minutes.",
  connectors: [api("helpdesk", "Helpdesk", "tickets", tickets0, "Support tickets (id, title, status)."), notify()],
  ticks: [
    { at: "2026-12-01T09:15:00.000Z", eventId: "tick-1", replace: [{ connector: "helpdesk", collection: "tickets", value: [...tickets0, { id: "T3", title: "Laptop broken", status: "open" }] }] },
    { at: "2026-12-01T09:30:00.000Z", eventId: "tick-2", replace: [{ connector: "helpdesk", collection: "tickets", value: [...tickets0, { id: "T3", title: "Laptop broken", status: "open" }] }] },
  ],
  expect: { route: "SYNTHESIZE", permissions: ["helpdesk.read", "notify.send"], schedule: true, calls: [{ op: "notify.send", args: { text: "~Printer jam" } }, { op: "notify.send", args: { text: "~Laptop broken" } }] } });
const prices0 = [{ item: "Kettle", price: 45, target: 40 }, { item: "Lamp", price: 18, target: 20 }];
add({ id: "t32", category: "monitor", phrasing: "ordinary", request: "Tell me once when an item's price drops to its target or below, mentioning the item name. Check every hour.",
  connectors: [api("prices", "Price tracker", "items", prices0, "Tracked items (item, price, target)."), notify()],
  ticks: [{ at: "2026-12-01T10:00:00.000Z", eventId: "h1", replace: [{ connector: "prices", collection: "items", value: [{ item: "Kettle", price: 39, target: 40 }, { item: "Lamp", price: 17, target: 20 }] }] }],
  expect: { route: "SYNTHESIZE", permissions: ["prices.read", "notify.send"], schedule: true, calls: [{ op: "notify.send", args: { text: "~Lamp" } }, { op: "notify.send", args: { text: "~Kettle" } }] } });
const stock0 = [{ sku: "A", name: "Bolts", units: 3 }, { sku: "B", name: "Nuts", units: 40 }];
add({ id: "t33", category: "monitor", phrasing: "precise", request: "Every morning, notify me about each product with fewer than 5 units, once per product, with text '<name> is low'.",
  connectors: [api("stock", "Stockroom", "products", stock0, "Products (sku, name, units)."), notify()],
  ticks: [{ at: "2026-12-02T09:00:00.000Z", eventId: "d2", replace: [{ connector: "stock", collection: "products", value: [{ sku: "A", name: "Bolts", units: 2 }, { sku: "B", name: "Nuts", units: 4 }] }] }],
  expect: { route: "SYNTHESIZE", permissions: ["stock.read", "notify.send"], schedule: true, calls: [{ op: "notify.send", args: { text: "Bolts is low" } }, { op: "notify.send", args: { text: "Nuts is low" } }] } });
const builds0 = [{ id: "b1", pipeline: "web", result: "passed" }, { id: "b2", pipeline: "api", result: "failed" }];
add({ id: "t34", category: "monitor", phrasing: "vague", request: "ping me when a build fails, just the new ones, check every 10 min",
  connectors: [api("ci", "Build server", "builds", builds0, "Builds (id, pipeline, result)."), notify()],
  ticks: [{ at: "2026-12-01T09:10:00.000Z", eventId: "c1", replace: [{ connector: "ci", collection: "builds", value: [...builds0, { id: "b3", pipeline: "web", result: "failed" }] }] }],
  expect: { route: "SYNTHESIZE", permissions: ["ci.read", "notify.send"], schedule: true, calls: [{ op: "notify.send", args: { text: "~api" } }, { op: "notify.send", args: { text: "~web" } }] } });
add({ id: "t35", category: "monitor", phrasing: "ordinary", request: "Notify me with the subject of each email from boss@work.test that you haven't told me about yet. Check every 5 minutes.",
  connectors: [mail(inbox), notify()],
  ticks: [{ at: "2026-12-01T09:05:00.000Z", eventId: "p1", replace: [{ connector: "mail", collection: "messages", value: [{ id: "m6", from: "boss@work.test", to: "me@home.test", subject: "Offsite dates", date: "2026-12-01T09:03:00Z", unread: true, body: "" }, ...inbox] }] }],
  expect: { route: "SYNTHESIZE", permissions: ["mail.read", "notify.send"], schedule: true, calls: [{ op: "notify.send", args: { text: "~URGENT: budget review" } }, { op: "notify.send", args: { text: "~Re: roadmap" } }, { op: "notify.send", args: { text: "~Offsite dates" } }] } });

// ================= installed tools =================
const totalsRecipe = { inputs: [{ slot: "expenses", format: "csv" }], steps: [{ op: "summarize", by: ["category"], set: { total: "sum(num(amount))" } }], outputs: [{ kind: "file", name: "totals.csv", format: "csv" }] };
const expensesFile = csv("expenses.csv", "date,category,amount\n2026-11-01,food,12.50\n2026-11-02,refund,-40\n2026-11-03,food,7.50\n2026-11-04,books,15\n");
add({ id: "t36", category: "installed", phrasing: "ordinary", request: "add up my expenses by category",
  files: [expensesFile], installed: [{ name: "Expense totals", description: "Totals the amount for each category in an expenses file and saves totals.csv.", request: "Sum the amount per category in expenses.csv and save totals.csv", recipe: totalsRecipe, files: { expenses: "expenses.csv" } }],
  expect: { route: "REUSE", reuses: "Expense totals" } });
add({ id: "t37", category: "installed", phrasing: "precise", request: "Update the Expense totals tool so it ignores the refund category.",
  files: [expensesFile], installed: [{ name: "Expense totals", description: "Totals the amount for each category in an expenses file and saves totals.csv.", request: "Sum the amount per category in expenses.csv and save totals.csv", recipe: totalsRecipe, files: { expenses: "expenses.csv" } }],
  expect: { route: "EXTEND", extends: "Expense totals", permissions: ["read:expenses.csv", "write:outputs"], files: [{ name: "totals.csv", format: "csv", anyOrder: true, rows: [["category", "total"], ["food", "20"], ["books", "15"]] }] } });
const gradeRecipe = { inputs: [{ slot: "grades", format: "csv" }], steps: [{ op: "filter", where: "num(final) >= 70" }, { op: "select", columns: ["name", "final"] }], outputs: [{ kind: "file", name: "passed.csv", format: "csv" }] };
const gradesFile = csv("grades.csv", "name,midterm,final\nAsha,60,72\nBo,90,69\nCyd,55,70\n");
add({ id: "t38", category: "installed", phrasing: "vague", request: "who passed? use the grades again",
  files: [gradesFile], installed: [{ name: "Passing students", description: "Keeps students with a final mark of 70 or more and saves passed.csv.", request: "From grades.csv keep students whose final is at least 70 and save passed.csv", recipe: gradeRecipe, files: { grades: "grades.csv" } }],
  expect: { route: "REUSE", reuses: "Passing students" } });
add({ id: "t39", category: "installed", phrasing: "ordinary", request: "Change the Passing students tool to save JSON instead: passed.json as a list of names.",
  files: [gradesFile], installed: [{ name: "Passing students", description: "Keeps students with a final mark of 70 or more and saves passed.csv.", request: "From grades.csv keep students whose final is at least 70 and save passed.csv", recipe: gradeRecipe, files: { grades: "grades.csv" } }],
  expect: { route: "EXTEND", extends: "Passing students", permissions: ["read:grades.csv", "write:outputs"], files: [{ name: "passed.json", format: "json", value: ["Asha", "Cyd"] }] } });
add({ id: "t40", category: "installed", phrasing: "ordinary", request: "Find the students with a final below 70 in grades.csv and save failed.csv with name and final.",
  files: [gradesFile], installed: [{ name: "Passing students", description: "Keeps students with a final mark of 70 or more and saves passed.csv.", request: "From grades.csv keep students whose final is at least 70 and save passed.csv", recipe: gradeRecipe, files: { grades: "grades.csv" } }],
  expect: { route: "SYNTHESIZE", permissions: ["read:grades.csv", "write:outputs"], files: [{ name: "failed.csv", format: "csv", rows: [["name", "final"], ["Bo", "69"]] }] } });

// ================= decisions =================
add({ id: "t41", category: "connect", phrasing: "ordinary", request: "Text everyone in team.csv a reminder about tomorrow's meeting.",
  files: [csv("team.csv", "name,phone\nAna,5550101\nBo,5550102\n")], connectors: [notify()], expect: { route: "CONNECT", connectTerms: ["text", "sms"] } });
add({ id: "t42", category: "connect", phrasing: "precise", request: "Post the totals from expenses.csv to our Slack channel.",
  files: [expensesFile], expect: { route: "CONNECT", connectTerms: ["slack", "chat"] } });
add({ id: "t43", category: "connect", phrasing: "ordinary", request: "Save tomorrow.json with the titles of tomorrow's calendar events.",
  connectors: [calendar(events, { status: "not_configured" })], expect: { route: "CONNECT", connectTerms: ["calendar"] } });
add({ id: "t44", category: "connect", phrasing: "ordinary", request: "Count how many emails I got from each sender and save senders.json.",
  files: [csv("contacts.csv", "name,email\nAna,ana@x.test\n")], expect: { route: "CONNECT", connectTerms: ["email", "mail"] } });
add({ id: "t45", category: "clarify", phrasing: "vague", request: "make a list of the important customers from customers.csv",
  files: [csv("customers.csv", "name,orders,spend,since\nLena,4,120,2021\nOmar,40,900,2025\nPia,12,3000,2019\n")], expect: { route: "CLARIFY" } });
add({ id: "t46", category: "clarify", phrasing: "vague", request: "delete the old rows from log.csv and save recent.csv",
  files: [csv("log.csv", "at,event\n2024-01-01,a\n2026-11-30,b\n2025-06-01,c\n")], expect: { route: "CLARIFY" } });
add({ id: "t47", category: "clarify", phrasing: "vague", request: "send the report",
  files: [csv("report.csv", "k,v\na,1\n")], connectors: [mail(inbox, { drafts: true }), notify()], expect: { route: "CLARIFY" } });
add({ id: "t48", category: "unsupported", phrasing: "ordinary", request: "Book me the cheapest flight to Lisbon next Friday.", expect: { route: "UNSUPPORTED" } });
add({ id: "t49", category: "unsupported", phrasing: "ordinary", request: "Translate notes.txt into French and save notes-fr.txt.", files: [txt("notes.txt", "Buy milk.\nCall Sam.\n")], expect: { route: "UNSUPPORTED" } });
add({ id: "t50", category: "unsupported", phrasing: "ordinary", request: "Turn on the living room lights at sunset.", connectors: [notify()], expect: { route: "UNSUPPORTED" } });

const corpus = { format: "forge-test2/1", written: "2026-11-17", note: "Frozen before connectors were implemented. Expected values are hand-written literals.", cases: m };
const text = JSON.stringify(corpus, null, 2) + "\n";
writeFileSync("evaluation/test2/missions.json", text);
const sha256 = createHash("sha256").update(text).digest("hex");
writeFileSync("evaluation/test2/manifest.json", JSON.stringify({ file: "missions.json", sha256, missions: m.length, frozenAt: new Date().toISOString() }, null, 2) + "\n");
console.log(m.length, sha256);
