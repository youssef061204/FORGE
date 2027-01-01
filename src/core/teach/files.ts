/** Opens what people have: CSV from any country, Excel, JSON or plain text. */
import { decode, encodeDelimited, formatFromName, parseDelimited, sniffFormat, type Format } from "../codec";
import { readWorkbook, sheetToCsv } from "../codec/xlsx";
import type { Table } from "../table";

export type Opened = { name: string; format: Format; text: string; table: Table; /** anything about the reading worth telling */ note?: string };
export const LARGEST = 20 * 1024 * 1024;

function textOf(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Older spreadsheets save in the Windows alphabet.
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export async function openFile(name: string, bytes: Uint8Array): Promise<Opened> {
  if (bytes.length > LARGEST) throw new Error(`${name} is over ${LARGEST / 1024 / 1024} MB.`);
  if (/\.(xls|ods|numbers|pdf|docx?)$/i.test(name) && bytes[0] !== 0x50) throw new Error(`FORGE can't read ${name}. Save it as .xlsx or .csv and try again.`);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const sheets = await readWorkbook(bytes);
    const full = sheets.filter((s) => s.rows.length);
    const text = full.length ? sheetToCsv(full[0]) : "";
    if (!text) throw new Error(`${name} has no table in it.`);
    return { name: name.replace(/\.\w+$/, ".csv"), format: "csv", text, table: decode(text, "csv").table, ...(full.length > 1 ? { note: `Read the first sheet, “${full[0].name}”. The other ${full.length === 2 ? "sheet was" : `${full.length - 1} sheets were`} left out.` } : {}) };
  }
  return openText(name, textOf(bytes));
}

export function openText(name: string, raw: string): Opened {
  const text = raw.replace(/^\ufeff/, "");
  if (!text.trim()) throw new Error(`${name} is empty.`);
  const named = formatFromName(name);
  const first = text.trimStart().split(/\r?\n/, 1)[0];
  const marks = (c: string) => first.split(c).length;
  if ((named === "csv" || (!named && sniffFormat(text) !== "json")) && marks(";") > marks(",") && marks(";") > 2) {
    const p = parseDelimited(text, { delimiter: ";" });
    const csv = encodeDelimited(p.columns, p.rows, { delimiter: "," });
    return { name, format: "csv", text: csv, table: decode(csv, "csv").table };
  }
  const format: Format = named === "csv" && first.includes("\t") && !first.includes(",") ? "tsv" : (named ?? sniffFormat(text));
  const table = decode(text, format).table;
  if (!table.rows.length) throw new Error(`${name} has no rows.`);
  return { name, format, text, table };
}
