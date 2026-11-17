/** Minimal RFC 5322 / MIME reading: enough for from, to, subject, date and the plain-text body. */

export type ParsedMail = { messageId?: string; from: string; fromName: string; to: string; subject: string; date: string | null; body: string };

function unfold(head: string): Map<string, string> {
  const out = new Map<string, string>();
  let last = "";
  for (const line of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && last) out.set(last, `${out.get(last)} ${line.trim()}`);
    else {
      const m = /^([\w-]+):\s*(.*)$/.exec(line);
      if (m) {
        last = m[1].toLowerCase();
        if (!out.has(last)) out.set(last, m[2]);
      }
    }
  }
  return out;
}

function decodeBytes(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(charset.toLowerCase().replace(/^us-ascii$/, "utf-8")).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function fromBase64(s: string): Uint8Array {
  return Uint8Array.from(Buffer.from(s.replace(/\s+/g, ""), "base64"));
}

function fromQuotedPrintable(s: string, header = false): Uint8Array {
  const t = (header ? s.replace(/_/g, " ") : s).replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) {
      bytes.push(parseInt(t.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(...new TextEncoder().encode(t[i]));
  }
  return Uint8Array.from(bytes);
}

/** =?utf-8?B?...?= and =?utf-8?Q?...?= encoded words. */
export function decodeWords(v: string): string {
  return v.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=\s*/g, (_, cs: string, enc: string, data: string) => decodeBytes(enc.toUpperCase() === "B" ? fromBase64(data) : fromQuotedPrintable(data, true), cs));
}

function address(v: string): { addr: string; name: string } {
  const m = /^(.*)<([^>]+)>\s*$/.exec(v);
  if (m) return { addr: m[2].trim().toLowerCase(), name: decodeWords(m[1]).trim().replace(/^"|"$/g, "") };
  return { addr: v.trim().toLowerCase(), name: "" };
}

function part(raw: string): { headers: Map<string, string>; body: string } {
  const split = /\r?\n\r?\n/.exec(raw);
  const head = split ? raw.slice(0, split.index) : raw;
  const body = split ? raw.slice(split.index + split[0].length) : "";
  return { headers: unfold(head), body };
}

function textOf(headers: Map<string, string>, body: string, depth = 0): string {
  const type = (headers.get("content-type") ?? "text/plain").toLowerCase();
  if (type.startsWith("multipart/") && depth < 4) {
    const b = /boundary="?([^";]+)"?/i.exec(headers.get("content-type") ?? "")?.[1];
    if (!b) return "";
    const parts = body.split(`--${b}`).slice(1).filter((p) => !p.startsWith("--"));
    let html = "";
    for (const p of parts) {
      const sub = part(p.replace(/^\r?\n/, ""));
      const t = (sub.headers.get("content-type") ?? "text/plain").toLowerCase();
      if (t.startsWith("text/plain") || t.startsWith("multipart/")) {
        const text = textOf(sub.headers, sub.body, depth + 1);
        if (text) return text;
      } else if (t.startsWith("text/html") && !html) html = textOf(sub.headers, sub.body, depth + 1);
    }
    return html;
  }
  const charset = /charset="?([^";]+)"?/i.exec(type)?.[1] ?? "utf-8";
  const enc = (headers.get("content-transfer-encoding") ?? "").toLowerCase();
  let text = enc === "base64" ? decodeBytes(fromBase64(body), charset) : enc === "quoted-printable" ? decodeBytes(fromQuotedPrintable(body), charset) : body;
  if (type.startsWith("text/html")) text = text.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  return text.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
}

export function parseMail(raw: string): ParsedMail {
  const { headers, body } = part(raw);
  const from = address(decodeWords(headers.get("from") ?? ""));
  const date = headers.get("date");
  const parsed = date ? new Date(date) : null;
  return {
    messageId: headers.get("message-id")?.replace(/[<>]/g, "").trim(),
    from: from.addr,
    fromName: from.name,
    to: (headers.get("to") ?? "").split(",").map((t) => address(decodeWords(t)).addr).filter(Boolean).join(", "),
    subject: decodeWords(headers.get("subject") ?? "").trim(),
    date: parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : null,
    body: textOf(headers, body).slice(0, 20_000),
  };
}

/** Splits an mbox file into raw messages. */
export function splitMbox(text: string): string[] {
  return text
    .split(/^From .*\r?\n/m)
    .map((m) => m.replace(/^>(>*From )/gm, "$1"))
    .filter((m) => m.trim());
}

export function formatMail(m: { from: string; to: string; subject: string; body: string; date: Date; messageId: string }): string {
  const enc = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?utf-8?B?${Buffer.from(s).toString("base64")}?=`);
  return [`From: ${m.from}`, `To: ${m.to}`, `Subject: ${enc(m.subject)}`, `Date: ${m.date.toUTCString()}`, `Message-ID: <${m.messageId}>`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: 8bit", "X-FORGE-Draft: yes", "", m.body, ""].join("\r\n");
}
