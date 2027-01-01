"use client";
/** Talks to the Teach worker, and packs a taught rule into one offline HTML file. */
import type { Learned } from "@/core/teach";
import type { Ask, Told } from "./teach.worker";

export class Lesson {
  private worker = new Worker(new URL("./teach.worker.ts", import.meta.url), { type: "module" });
  private seq = 0;
  private waiting = new Map<number, { done: (t: Told) => void; fail: (e: Error) => void; progress?: (done: number, all: number) => void }>();
  constructor() {
    this.worker.onmessage = (m: MessageEvent<Told>) => {
      const w = this.waiting.get(m.data.id);
      if (!w) return;
      if (m.data.kind === "progress") return w.progress?.(m.data.done, m.data.all);
      this.waiting.delete(m.data.id);
      if (m.data.kind === "error") w.fail(new Error(m.data.error));
      else w.done(m.data);
    };
    this.worker.onerror = () => {
      for (const w of this.waiting.values()) w.fail(new Error("The search stopped unexpectedly. Try again, or try a shorter file."));
      this.waiting.clear();
    };
  }
  send<K extends Told["kind"]>(ask: Ask, kind: K, progress?: (done: number, all: number) => void): Promise<Extract<Told, { kind: K }>> {
    const id = ++this.seq;
    return new Promise((done, fail) => {
      this.waiting.set(id, { done: (t) => (t.kind === kind ? done(t as Extract<Told, { kind: K }>) : fail(new Error("Unexpected answer."))), fail, progress });
      this.worker.postMessage({ ...ask, id });
    });
  }
  close() {
    this.worker.terminate();
  }
}

const STYLE = `:root{color-scheme:light dark}body{margin:0;font:16px/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText}main{max-width:860px;margin:0 auto;padding:40px 20px}h1{font-size:28px;margin:0 0 4px}.lead,.foot,.said{opacity:.75}.drop{display:grid;gap:8px;border:2px dashed #b8722c;border-radius:12px;padding:18px;margin:16px 0}.scroll{overflow-x:auto;margin:16px 0}table{border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:6px 14px 6px 0;border-bottom:1px solid #8885;white-space:nowrap}.save{display:inline-block;background:#b8722c;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600}.stop,.look{border-left:4px solid #b8722c;padding:6px 12px}.stop{border-color:#c0392b}details{margin-top:28px}summary{cursor:pointer}.foot{font-size:13px;margin-top:40px}`;
/** Nothing in the data may end the script early. */
const inline = (s: string) => s.replace(/<(?=[/!]|script)/gi, "\\u003c").replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);

export function offlinePage(title: string, learned: Learned, program: string, continental = false): string {
  const tool = { title, recipe: learned.recipe, steps: learned.steps, facts: learned.facts, made: new Date().toISOString().slice(0, 10), ...(continental ? { continental } : {}) };
  const safe = title.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>${safe}</title>
<style>${STYLE}</style>
<body>
<script>window.FORGE_TOOL=${inline(JSON.stringify(tool))};</script>
<script>${program.replace(/<\/script/gi, "<\\/script")}</script>
</body>
</html>
`;
}

export function save(name: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
