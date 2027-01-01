/**
 * The program inside a downloaded tool: one HTML file that runs the taught rule
 * with no server, no install and no network (the page's own policy forbids it).
 * Built by scripts/build-offline.mjs into public/offline-tool.js.
 */
import type { Recipe } from "../core/recipe/schema";
import { makeReport, type Named } from "../core/teach/make";
import { continental, openFile } from "../core/teach/files";
import { checkNewFile, type Facts } from "../core/teach/guard";

type Tool = { title: string; recipe: Recipe; steps: string[]; facts: Facts; made: string; continental?: boolean };
declare global {
  interface Window {
    FORGE_TOOL: Tool;
  }
}

const tool = window.FORGE_TOOL;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: Node[]) => {
  const e = Object.assign(document.createElement(tag), props);
  if (text) e.textContent = text;
  e.append(...kids);
  return e;
};
const files = new Map<string, Named>();
const out = el("section", "", { id: "out" });
out.setAttribute("aria-live", "polite");

function show() {
  const slots = tool.recipe.inputs.map((i) => i.slot);
  out.replaceChildren();
  if (!slots.every((s) => files.has(s))) return;
  const fresh = [...files.values()];
  const notes = checkNewFile(tool.facts, fresh);
  for (const n of notes) out.append(el("p", n.text, { className: n.level }));
  try {
    const plain = makeReport(tool.recipe, fresh, new Date().toISOString());
    const made = tool.continental ? continental(plain) : plain;
    const link = el("a", `Save ${made.name}`, { className: "save", download: made.name, href: URL.createObjectURL(new Blob([made.format === "csv" ? "\ufeff" + made.text : made.text], { type: "text/plain" })) });
    const head = el("tr", "", {}, ...made.table.columns.map((c) => el("th", c)));
    const body = made.table.rows.slice(0, 500).map((r) => el("tr", "", {}, ...made.table.columns.map((c) => el("td", r[c] === null || r[c] === undefined ? "" : String(r[c])))));
    out.append(el("p", "", {}, link), el("div", "", { className: "scroll" }, el("table", "", {}, el("thead", "", {}, head), el("tbody", "", {}, ...body))));
    if (made.table.rows.length > 500) out.append(el("p", `${made.table.rows.length - 500} more lines are in the saved file.`));
  } catch (e) {
    out.append(el("p", `The report couldn't be made: ${(e as Error).message}`, { className: "stop" }));
  }
}

const pickers = tool.recipe.inputs.map((i) => {
  const said = el("span", "No file yet", { className: "said" });
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".csv,.tsv,.txt,.json,.xlsx";
  const take = async (f?: File) => {
    if (!f) return;
    try {
      const o = await openFile(f.name, new Uint8Array(await f.arrayBuffer()));
      files.set(i.slot, { slot: i.slot, table: o.table });
      said.textContent = `${f.name}, ${o.table.rows.length} lines${o.note ? `. ${o.note}` : ""}`;
    } catch (e) {
      files.delete(i.slot);
      said.textContent = (e as Error).message;
    }
    show();
  };
  input.onchange = () => void take(input.files?.[0]);
  const box = el("label", "", { className: "drop" }, el("strong", i.slot), input, said);
  box.ondragover = (e) => e.preventDefault();
  box.ondrop = (e) => {
    e.preventDefault();
    void take(e.dataTransfer?.files[0]);
  };
  return box;
});

document.title = tool.title;
document.body.append(
  el("main", "", {}, el("h1", tool.title), el("p", "Choose this month's file. Everything happens on this computer; this page can't send anything anywhere.", { className: "lead" }), ...pickers, out, el("details", "", {}, el("summary", "What it does"), el("ol", "", {}, ...tool.steps.map((s) => el("li", s)))), el("p", `Made with FORGE on ${tool.made}.`, { className: "foot" })),
);
