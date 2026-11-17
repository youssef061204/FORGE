// Development missions for connectors (NOT held out; iterate freely).
// Different domains from test set 2. node evaluation/dev2/make.mjs
import { writeFileSync } from "node:fs";

const S = (props = {}, required = []) => ({ type: "object", properties: props, required, additionalProperties: false });
const str = { type: "string" };
const notify = () => ({ id: "notify", name: "Notifications", status: "connected", capabilities: ["notify.local"], description: "Shows a notification on this computer.", operations: [{ id: "notify.send", kind: "write", permission: "notify.send", description: "Show a notification with a title and text", inputSchema: S({ title: str, text: str }, ["text"]), effect: { kind: "append", collection: "sent" } }], collections: { sent: [] } });
const api = (id, name, collection, rows, description, writes = []) => ({ id, name, status: "connected", capabilities: [`${id}.read`, ...(writes.length ? [`${id}.write`] : [])], description, operations: [{ id: `${id}.${collection}`, kind: "read", permission: `${id}.read`, description: `List ${collection}`, inputSchema: S(), result: { collection } }, ...writes], collections: { [collection]: rows } });
const NOW = "2027-03-10T12:00:00.000Z";
const m = [];
const add = (x) => m.push({ now: NOW, files: [], connectors: [], installed: [], ticks: [], repeatEvent: true, ...x });

const plants = [{ id: "p1", name: "Fern", moisture: 18 }, { id: "p2", name: "Cactus", moisture: 60 }, { id: "p3", name: "Basil", moisture: 22 }];
add({ id: "d01", category: "monitor", phrasing: "ordinary", request: "Notify me once for each plant whose moisture is under 25, with the plant name. Check every 30 minutes.",
  connectors: [api("garden", "Garden sensors", "plants", plants, "Plants (id, name, moisture)."), notify()],
  ticks: [{ at: "2027-03-10T12:30:00.000Z", eventId: "g1", replace: [{ connector: "garden", collection: "plants", value: [{ id: "p1", name: "Fern", moisture: 17 }, { id: "p2", name: "Cactus", moisture: 20 }, { id: "p3", name: "Basil", moisture: 40 }] }] }],
  expect: { route: "SYNTHESIZE", permissions: ["garden.read", "notify.send"], schedule: true, calls: [{ op: "notify.send", args: { text: "~Fern" } }, { op: "notify.send", args: { text: "~Basil" } }, { op: "notify.send", args: { text: "~Cactus" } }] } });
add({ id: "d02", category: "api", phrasing: "precise", request: "Save heavy.json: a list of the names of parcels heavier than 5 kg.",
  connectors: [api("parcels", "Parcel tracker", "parcels", [{ name: "Box A", kg: 7 }, { name: "Box B", kg: 2 }, { name: "Box C", kg: 5.5 }], "Parcels (name, kg).")],
  expect: { route: "SYNTHESIZE", permissions: ["parcels.read", "write:outputs"], files: [{ name: "heavy.json", format: "json", value: ["Box A", "Box C"] }] } });
const tasks = [{ id: "k1", title: "Write report", done: false, owner: "ana" }, { id: "k2", title: "Email client", done: true, owner: "bo" }, { id: "k3", title: "Fix bug", done: false, owner: "bo" }];
add({ id: "d03", category: "api-write", phrasing: "ordinary", request: "Mark every task owned by bo that isn't done as done.",
  connectors: [api("tasks", "Task board", "tasks", tasks, "Tasks (id, title, done, owner).", [{ id: "tasks.update", kind: "write", permission: "tasks.update", description: "Change a task's done flag or title, selected by id", inputSchema: S({ id: str, done: { type: "boolean" }, title: str }, ["id"]), effect: { kind: "update", collection: "tasks", key: "id" } }])],
  expect: { route: "SYNTHESIZE", permissions: ["tasks.read", "tasks.update"], calls: [{ op: "tasks.update", args: { id: "k3", done: "true" } }] } });
add({ id: "d04", category: "api-write", phrasing: "precise", request: "For each row in signups.csv add a task titled 'Welcome ' followed by the name.",
  files: [{ name: "signups.csv", format: "csv", text: "name,email\nRia,r@x.test\nSam,s@x.test\n" }],
  connectors: [api("tasks", "Task board", "tasks", tasks, "Tasks (id, title, done, owner).", [{ id: "tasks.add", kind: "write", permission: "tasks.add", description: "Add a task with a title", inputSchema: S({ title: str }, ["title"]), effect: { kind: "append", collection: "tasks" } }])],
  expect: { route: "SYNTHESIZE", permissions: ["read:signups.csv", "tasks.add"], calls: [{ op: "tasks.add", args: { title: "Welcome Ria" } }, { op: "tasks.add", args: { title: "Welcome Sam" } }] } });
add({ id: "d05", category: "notify", phrasing: "vague", request: "let me know which flights are delayed",
  connectors: [api("flights", "Flight board", "flights", [{ code: "LX1", status: "delayed" }, { code: "AF2", status: "on time" }, { code: "BA3", status: "Delayed" }], "Flights (code, status)."), notify()],
  expect: { route: "SYNTHESIZE", permissions: ["flights.read", "notify.send"], calls: [{ op: "notify.send", args: { text: "~LX1" } }, { op: "notify.send", args: { text: "~BA3" } }] } });
add({ id: "d06", category: "connect", phrasing: "ordinary", request: "Post a summary of flights.csv to Discord.", files: [{ name: "flights.csv", format: "csv", text: "code,status\nLX1,delayed\n" }], connectors: [notify()], expect: { route: "CONNECT", connectTerms: ["chat", "discord"] } });
add({ id: "d07", category: "clarify", phrasing: "vague", request: "clean up the data", files: [{ name: "data.csv", format: "csv", text: "a,b\n1,2\n" }], expect: { route: "CLARIFY" } });
add({ id: "d08", category: "clarify", phrasing: "vague", request: "show me the best ones from scores.csv", files: [{ name: "scores.csv", format: "csv", text: "name,score,time\nA,9,30\nB,7,12\n" }], expect: { route: "CLARIFY" } });
add({ id: "d09", category: "files", phrasing: "ordinary", request: "From scores.csv keep players with a score of at least 8 and save top.csv with name and score.", files: [{ name: "scores.csv", format: "csv", text: "name,score,time\nA,9,30\nB,7,12\nC,8,40\n" }], expect: { route: "SYNTHESIZE", permissions: ["read:scores.csv", "write:outputs"], files: [{ name: "top.csv", format: "csv", rows: [["name", "score"], ["A", "9"], ["C", "8"]] }] } });
add({ id: "d10", category: "unsupported", phrasing: "ordinary", request: "Water the garden at 6pm.", connectors: [notify()], expect: { route: "UNSUPPORTED" } });

writeFileSync("evaluation/dev2/missions.json", JSON.stringify({ format: "forge-test2/1", note: "development set; not held out", cases: m }, null, 2) + "\n");
console.log(m.length);
