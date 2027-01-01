/**
 * Reads the cells of an Excel workbook, with no library: an .xlsx file is a zip
 * of XML. Values come out as text the way CSV would hold them, dates as
 * YYYY-MM-DD. Formulas give their last saved result. Works in a browser and in Node.
 */
export type Sheet = { name: string; rows: string[][] };

const MAX_UNPACKED = 60 * 1024 * 1024;

/** The named files inside a zip, unpacked only when asked for. */
function unzip(bytes: Uint8Array): Map<string, () => Promise<string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("This isn't an Excel workbook.");
  const out = new Map<string, () => Promise<string>>();
  let at = view.getUint32(end + 16, true);
  let total = 0;
  for (let k = view.getUint16(end + 10, true); k > 0; k--) {
    if (view.getUint32(at, true) !== 0x02014b50) break;
    const [method, packed, size, n, m, c, start] = [view.getUint16(at + 10, true), view.getUint32(at + 20, true), view.getUint32(at + 24, true), view.getUint16(at + 28, true), view.getUint16(at + 30, true), view.getUint16(at + 32, true), view.getUint32(at + 42, true)];
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + n));
    out.set(name, async () => {
      if ((total += size) > MAX_UNPACKED) throw new Error("This workbook is too large to read here.");
      const from = start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true);
      const data = bytes.slice(from, from + packed);
      if (method === 0) return new TextDecoder().decode(data);
      if (method !== 8) throw new Error("This workbook is packed in a way FORGE can't read.");
      // Read piece by piece: the size written in the file can't be trusted.
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const text = new TextDecoder();
      let s = "";
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return s + text.decode();
        if ((got += value.length) > MAX_UNPACKED) throw new Error("This workbook is too large to read here.");
        s += text.decode(value, { stream: true });
      }
    });
    at += 46 + n + m + c;
  }
  return out;
}

const plain = (s: string) => s.replace(/&(lt|gt|quot|apos|amp|#x?[\da-f]+);/gi, (_, e: string) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[e.toLowerCase()] ?? String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1))));
const attr = (tag: string, name: string) => plain(new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1] ?? "");
/** All the text in a piece of XML, without the reading aids some languages add. */
const words = (xml: string) => [...xml.replace(/<rPh[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => plain(m[1])).join("");
const place = (ref: string) => [...(/^[A-Z]+/.exec(ref)?.[0] ?? "A")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

const BUILT_IN_DATES = new Set([14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
const BUILT_IN_TIMES = new Set([18, 19, 20, 21]);

function dateText(serial: number, kind: "date" | "time", from1904: boolean): string {
  const ms = Math.round((serial + (from1904 ? 1462 : 0) - 25569) * 86400) * 1000;
  const t = new Date(ms).toISOString();
  if (kind === "time" || serial < 1) return t.slice(11, t.slice(17, 19) === "00" ? 16 : 19);
  return Number.isInteger(serial) ? t.slice(0, 10) : `${t.slice(0, 10)} ${t.slice(11, t.slice(17, 19) === "00" ? 16 : 19)}`;
}

export async function readWorkbook(bytes: Uint8Array): Promise<Sheet[]> {
  const files = unzip(bytes);
  const get = async (name: string) => (await files.get(name)?.()) ?? "";
  const book = await get("xl/workbook.xml");
  if (!book) throw new Error("This isn't an Excel workbook. Save it as .xlsx or .csv and try again.");
  const links = new Map([...(await get("xl/_rels/workbook.xml.rels")).matchAll(/<Relationship\s([^>]*?)\/?>/g)].map((m) => [attr(m[1], "Id"), attr(m[1], "Target")]));
  const shared = [...(await get("xl/sharedStrings.xml")).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => words(m[1]));
  const styles = await get("xl/styles.xml");
  const custom = new Map([...styles.matchAll(/<numFmt\s([^>]*?)\/?>/g)].map((m) => [Number(attr(m[1], "numFmtId")), attr(m[1], "formatCode")]));
  const kinds = [...(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? "").matchAll(/<xf\s([^>]*?)\/?>/g)].map((m): "date" | "time" | undefined => {
    const id = Number(attr(m[1], "numFmtId"));
    if (BUILT_IN_DATES.has(id)) return id >= 45 && id <= 47 ? "time" : "date";
    if (BUILT_IN_TIMES.has(id)) return "time";
    const code = (custom.get(id) ?? "").replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
    return /[dy]/i.test(code) ? "date" : /h|s/i.test(code) ? "time" : undefined;
  });
  const from1904 = /date1904="(1|true)"/.test(book);
  const out: Sheet[] = [];
  for (const m of book.matchAll(/<sheet\s([^>]*?)\/?>/g)) {
    if (attr(m[1], "state") === "hidden") continue;
    const target = links.get(attr(m[1], "r:id")) ?? "";
    const xml = await get(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    const rows: string[][] = [];
    for (const r of xml.matchAll(/<row(?:\s([^>]*?))?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const row: string[] = [];
      for (const c of (r[2] ?? "").matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const [tag, body] = [c[1], c[2] ?? ""];
        const ref = attr(tag, "r");
        const at = ref ? place(ref) : row.length;
        if (at > 2000) continue;
        const v = plain(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
        const type = attr(tag, "t");
        const kind = kinds[Number(attr(tag, "s") || 0)];
        while (row.length < at) row.push("");
        row[at] = type === "s" ? (shared[Number(v)] ?? "") : type === "inlineStr" ? words(body) : type === "b" ? (v === "1" ? "true" : "false") : type === "e" || type === "str" || v === "" ? (type === "e" ? "" : v) : kind ? dateText(Number(v), kind, from1904) : String(Number(Number(v).toPrecision(15)));
      }
      const n = Number(attr(r[1] ?? "", "r"));
      while (n && rows.length < n - 1 && rows.length < 200_000) rows.push([]);
      rows.push(row);
    }
    out.push({ name: attr(m[1], "name"), rows });
  }
  if (!out.length) throw new Error("This workbook has no sheets.");
  return out;
}

/** The table on a sheet as CSV: titles above it and empty rows and columns are left out. */
export function sheetToCsv(sheet: Sheet): string {
  const filled = (r: string[]) => r.filter((v) => v.trim() !== "").length;
  const most = Math.max(0, ...sheet.rows.map(filled));
  const top = sheet.rows.findIndex((r) => filled(r) >= Math.max(1, Math.ceil(most * 0.7)));
  if (top < 0) return "";
  const head = sheet.rows[top];
  const use = head.map((h, j) => j).filter((j) => head[j].trim() !== "" || sheet.rows.slice(top + 1).some((r) => (r[j] ?? "").trim() !== ""));
  const cell = (v: string) => (/[",\n\r]|^\s|\s$/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  const names = new Map<string, number>();
  const name = (j: number) => {
    const base = head[j].trim() || `column ${j + 1}`;
    const n = (names.get(base) ?? 0) + 1;
    names.set(base, n);
    return n > 1 ? `${base} ${n}` : base;
  };
  return [use.map(name), ...sheet.rows.slice(top + 1).filter((r) => filled(r) > 0).map((r) => use.map((j) => r[j] ?? ""))].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}
