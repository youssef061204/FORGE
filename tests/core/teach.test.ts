import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decode } from "../../src/core/codec";
import { readWorkbook, sheetToCsv } from "../../src/core/codec/xlsx";
import { profileTable, schemaOf } from "../../src/core/profile";
import { compileRecipe, runPlan } from "../../src/core/recipe/engine";
import type { Recipe } from "../../src/core/recipe/schema";
import { learned, makeReport } from "../../src/core/teach";
import { continental, openFile, openText } from "../../src/core/teach/files";
import { checkNewFile } from "../../src/core/teach/guard";
import { findMistake } from "../../src/core/teach/mistakes";
import { speak } from "../../src/core/teach/say";
import { answer, begin } from "../../src/core/teach/session";
import { unused } from "../../src/core/teach/trust";
import { lowerAndVerify } from "../../src/server/verify";
import { TEACH_SAMPLES } from "../../src/showcase/teach-samples";

const now = "2026-04-01T09:00:00Z";
const inputs = (files: { name: string; text: string }[]) => files.map((f) => { const o = openText(f.name, f.text); return { slot: f.name.replace(/\.\w+$/, ""), format: o.format, table: o.table }; });
const report = (text: string) => ({ name: "report.csv", format: "csv" as const, text });

/** Runs a recipe both ways: FORGE's own engine and the TypeScript it writes. */
function both(steps: Recipe["steps"], text: string): string {
  const table = decode(text, "csv").table;
  const recipe: Recipe = { inputs: [{ slot: "data", format: "csv" }], steps, outputs: [{ kind: "file", name: "out.csv", format: "csv" }] };
  const plan = compileRecipe(recipe, { data: schemaOf(profileTable(table)) }, { now });
  const out = runPlan(plan, { data: table }, { now }).outputs[0];
  expect(lowerAndVerify(recipe, plan, [{ data: table }], now).checks.every((c) => c.passed)).toBe(true);
  return out.kind === "file" ? out.text : "";
}

describe("what the language gained", () => {
  it("adds a total line", () => {
    expect(both([{ op: "total", set: { item: "'Total'", qty: "sum(num(qty))" } }], "item,qty,note\nMug,2,a\nBowl,3,b\n")).toBe("item,qty,note\nMug,2,a\nBowl,3,b\nTotal,5,\n");
  });
  it("keeps the first few of each group", () => {
    expect(both([{ op: "sort", by: ["num(score) desc"] }, { op: "limit", n: 1, by: ["team"] }], "team,score\nA,1\nB,5\nA,9\nB,2\n")).toBe("team,score\nA,9\nB,5\n");
  });
  it("reads and writes dates the way a country does", () => {
    expect(both([{ op: "derive", set: { iso: "parse_date(day, 'DD/MM/YYYY')", long: "format_date(parse_date(day, 'DD/MM/YYYY'), 'D MMM YYYY')" } }], "day\n03/04/2026\n")).toBe("day,iso,long\n03/04/2026,2026-04-03,3 Apr 2026\n");
  });
  it("looks along the rows", () => {
    expect(both([{ op: "derive", set: { change: "num(v) - previous(num(v))", so_far: "running_total(num(v))" } }], "v\n0.1\n0.2\n0.4\n")).toBe("v,change,so_far\n0.1,,0.1\n0.2,0.1,0.3\n0.4,0.2,0.7\n");
  });
  it("counts clock time past midnight, and writes fixed decimals", () => {
    expect(both([{ op: "derive", set: { hours: "hours_between(start, end)", pay: "fixed(hours_between(start, end) * 1200, 2, ',')" } }], "start,end\n22:00,06:30\n")).toBe('start,end,hours,pay\n22:00,06:30,8.5,"10,200.00"\n');
  });
});

describe("what the language gained later", () => {
  it("counts whole months, and not one that isn't over", () => {
    expect(both([{ op: "derive", set: { months: "months_between(joined, left)" } }], "joined,left\n2026-01-31,2026-02-28\n2026-01-15,2026-04-14\n2026-01-15,2026-04-15\n")).toMatch(/2026-04-14,2\n2026-01-15,2026-04-15,3\n$/);
  });
});

/** Teaches from one month and runs the rule on another, without answering anything. */
function next(files: { name: string; text: string }[], text: string, hint: string, later: { name: string; text: string }[]): string {
  const s = begin(inputs(files), report(text), { now, hint });
  expect(s.lessons.length).toBeGreaterThan(0);
  return makeReport(s.lessons[0].recipe, inputs(later), now).text;
}

describe("reading the sentence", () => {
  it("counts by grades the sentence spells out, one of them a single letter", () => {
    const marks = (xs: number[]) => [{ name: "exams.csv", text: `candidate,mark\n${xs.map((x, i) => `${501 + i},${x}`).join("\n")}\n` }];
    const out = next(marks([82, 66, 51, 30, 91, 70, 55, 41, 64, 79]), "grade,candidates\nA,2\nB,3\nC,3\nD,2\n", "Number of candidates with each grade: A from 80, B from 65, C from 50, D below.", marks([80, 79, 65, 64, 50, 49, 10]));
    expect(out).toBe("grade,candidates\nA,1\nB,2\nC,2\nD,2\n");
  });
  it("gives the last payment of everyone, even two people with one name", () => {
    const people = { name: "people.csv", text: "id,name\n1,Ada Lowe\n2,Ben Oak\n3,Ada Lowe\n4,Cy Dunn\n" };
    const pay = (rows: string) => ({ name: "payments.csv", text: `member,paid_on,amount\n${rows}` });
    const out = next([people, pay("1,2026-01-05,10\n2,2026-02-01,15\n1,2026-03-09,10\n3,2026-01-20,25\n2,2026-01-11,10\n")], "name,last_paid\nAda Lowe,2026-03-09\nBen Oak,2026-02-01\nAda Lowe,2026-01-20\nCy Dunn,\n", "Date of each member's latest payment, blank if they never paid.", [people, pay("4,2026-03-02,10\n1,2026-02-05,10\n4,2026-03-20,10\n")]);
    expect(out).toBe("name,last_paid\nAda Lowe,2026-02-05\nBen Oak,\nAda Lowe,\nCy Dunn,2026-03-20\n");
  });
});

describe("teach by example", () => {
  for (const t of TEACH_SAMPLES.filter((x) => x.id !== "slip"))
    it(`learns “${t.title}” and gets the next month right`, () => {
      let s = begin(inputs(t.files), report(t.report.text), { now: t.now });
      for (let k = 0; s.question && k < 5; k++) {
        // The person knows the biggest seller comes first.
        const sold = s.question.options.findIndex((o) => { const v = o.rows.slice(0, -1).map((r) => Number(r.sales)); return v.every((x, i) => !i || x <= v[i - 1]); });
        s = answer(s, sold < 0 ? "skip" : { option: sold });
      }
      const l = learned(s)!;
      expect(makeReport(l.recipe, inputs(t.next), t.later).text).toBe(t.right);
      // Nobody mentions the hourly rate, so FORGE names it and asks for a look.
      expect(l.trust).toBe(t.id === "pay" ? "check" : "sure");
      expect(l.inferred.map((x) => x.value)).toEqual(t.id === "pay" ? ["14.5"] : []);
      expect(l.steps.length).toBeGreaterThan(1);
    });

  it("asks when two rules fit, and the answer settles it", () => {
    // Every order here is both paid and above 10: which one decides?
    const s = begin(inputs([{ name: "orders.csv", text: "id,amount,status\n1,20,paid\n2,5,open\n3,40,paid\n4,8,open\n5,30,paid\n" }]), report("id,amount\n1,20\n3,40\n5,30\n"), { now });
    expect(s.question).toBeDefined();
    const q = speak(s.question!, s.inputs[0].table);
    expect(q.options.length).toBeGreaterThan(1);
    const before = s.lessons.length;
    expect(answer(s, { option: 0 }).lessons.length).toBeLessThan(before);
  });

  it("points at the one figure that is wrong", () => {
    const t = TEACH_SAMPLES.find((x) => x.id === "slip")!;
    const slip = findMistake(inputs(t.files), report(t.report.text), { now: t.now, hint: t.hint });
    expect(slip).toMatchObject({ row: 1, column: "sales", says: "48.50", gives: 84.5 });
  }, 90_000);

  it("finds a total that wasn't updated", () => {
    const rows = "item,qty\nMug,2\nBowl,3\nMug,4\nPlate,1\nBowl,6\n";
    expect(findMistake(inputs([{ name: "sales.csv", text: rows }]), report("item,qty\nMug,6\nBowl,9\nPlate,1\nTotal,15\n"), { now })).toMatchObject({ row: 3, column: "qty", gives: 16 });
  }, 60_000);

  it("says nothing it can't back up", () => {
    const s = begin(inputs([{ name: "a.csv", text: "x\n1\n2\n3\n" }]), report("word\nowl\nfox\n"), { now });
    expect(s.lessons).toHaveLength(0);
    expect(learned(s)).toBeUndefined();
  }, 60_000);

  it("notices what is new in a later file", () => {
    const t = TEACH_SAMPLES[0];
    const facts = learned(begin(inputs(t.files), report(t.report.text), { now: t.now }))!.facts;
    const notes = (text: string) => checkNewFile(facts, inputs([{ name: "sales.csv", text }, t.files[1]])).map((n) => `${n.level}: ${n.text}`).join("\n");
    expect(notes("date,item,qty,status\n2026-05-01,Chai,2,paid\n")).toBe("");
    expect(notes("date,item,qty,status\n2026-05-01,Chai,2,void\n")).toMatch(/^look: “void” is new/);
    expect(notes("date,item,quantity,status\n2026-05-01,Chai,2,paid\n")).toMatch(/^stop: sales has no column called “qty”; it has “quantity” instead/);
    expect(notes("date,item,qty,status\n2026-05-01,Chai,two,paid\n")).toMatch(/^stop: “qty” should be a number/);
    // The tool that travels must not carry the example's rows.
    expect(JSON.stringify(facts)).not.toContain("2026-03");
  });
});

describe("how sure it is", () => {
  const learn = (file: string, out: string, hint: string) => learned(begin(inputs([{ name: "data.csv", text: file }]), report(out), { hint, now }))!;
  it("names a limit nobody mentioned", () => {
    const rows = [["a", 31], ["b", 4], ["c", 18], ["d", 9], ["e", 26], ["f", 2], ["g", 22]] as const;
    const l = learn(`id,kwh\n${rows.map((r) => r.join()).join("\n")}\n`, "id,kwh\na,31\nc,18\ne,26\ng,22\n", "The good days.");
    expect(l.trust).toBe("check");
    expect(l.inferred).toHaveLength(1);
  });
  it("trusts a limit that was said", () => {
    const l = learn("id,kwh\na,31\nb,4\nc,18\nd,9\ne,26\nf,2\ng,22\n", "id,kwh\na,31\nc,18\ne,26\ng,22\n", "Days over 15.");
    expect(l).toMatchObject({ trust: "sure", inferred: [], unused: [] });
  });
  it("says when a number in the sentence plays no part", () => {
    const recipe: Recipe = { inputs: [{ slot: "data", format: "csv" }], steps: [{ op: "derive", set: { fee: "round(words * rate, 2)" } }], outputs: [{ kind: "file", name: "o.csv", format: "csv" }] };
    expect(unused(recipe, "Words times rate, and never under 50.")).toEqual([50]);
    expect(unused({ ...recipe, steps: [{ op: "derive", set: { fee: "greatest(words * rate, 50)" } }] }, "Words times rate, and never under 50.")).toEqual([]);
  });
});

describe("figures worked out on the way", () => {
  it("adds minutes to a bare time, past midnight too, in both engines", () => {
    expect(both([{ op: "derive", set: { ends: "add_minutes(starts, mins * 1.25)" } }], "starts,mins\n09:00,150\n23:30,60\n")).toBe("starts,mins,ends\n09:00,150,12:07\n23:30,60,00:45\n");
  });
  it("learns when a supply runs out", () => {
    const pills = (rows: string) => [{ name: "pills.csv", text: `who,tablets,per_day,issued\n${rows}` }];
    const out = next(pills("Ana,28,1,2026-03-01\nBen,56,2,2026-03-10\nCy,84,1,2026-02-03\nDee,84,2,2026-03-20\nEli,28,2,2026-03-02\n"), "who,runs_out\nAna,2026-03-29\nBen,2026-04-07\nCy,2026-04-28\nDee,2026-05-01\nEli,2026-03-16\n", "When each one runs out.", pills("Fay,56,1,2026-04-01\nGus,28,2,2026-04-05\n"));
    expect(out).toBe("who,runs_out\nFay,2026-05-27\nGus,2026-04-19\n");
  });
  it("adds up before it rounds", () => {
    const shifts = (rows: string) => [{ name: "shifts.csv", text: `name,start,end\n${rows}` }];
    const out = next(shifts("Ana,09:00,12:30\nBen,10:00,14:00\nAna,13:00,17:00\nBen,08:00,11:30\nCy,09:00,15:30\n"), "name,hours\nAna,7.5\nBen,7.5\nCy,6.5\n", "Hours worked by each person.", shifts("Ana,09:00,09:20\nAna,10:00,10:20\nAna,11:00,11:20\n"));
    expect(out).toBe("name,hours\nAna,1\n");
  });
});

describe("opening files", () => {
  const zip = (files: Record<string, string>, pack: boolean) => {
    const parts: Buffer[] = [];
    const index: Buffer[] = [];
    let at = 0;
    for (const [name, text] of Object.entries(files)) {
      const raw = Buffer.from(text);
      const data = pack ? deflateRawSync(raw) : raw;
      const head = Buffer.alloc(30);
      head.writeUInt32LE(0x04034b50, 0), head.writeUInt16LE(pack ? 8 : 0, 8), head.writeUInt32LE(data.length, 18), head.writeUInt32LE(raw.length, 22), head.writeUInt16LE(name.length, 26);
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50, 0), entry.writeUInt16LE(pack ? 8 : 0, 10), entry.writeUInt32LE(data.length, 20), entry.writeUInt32LE(raw.length, 24), entry.writeUInt16LE(name.length, 28), entry.writeUInt32LE(at, 42);
      parts.push(head, Buffer.from(name), data), index.push(entry, Buffer.from(name));
      at += 30 + name.length + data.length;
    }
    const dir = Buffer.concat(index);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0), end.writeUInt16LE(Object.keys(files).length, 10), end.writeUInt32LE(dir.length, 12), end.writeUInt32LE(at, 16);
    return new Uint8Array(Buffer.concat([...parts, dir, end]));
  };
  const book = {
    "xl/workbook.xml": '<workbook><sheets><sheet name="R&amp;D" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>date</t></si><si><t>item</t></si><si><r><t>Mug </t></r><r><t>&lt;big&gt;</t></r></si><si><t>Report</t></si></sst>",
    "xl/styles.xml": '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd\\.mm\\.yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>',
    "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>3</v></c></row><row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="inlineStr"><is><t>price</t></is></c></row><row r="4"><c r="A4" s="1"><v>46085</v></c><c r="B4" t="s"><v>2</v></c><c r="C4"><v>0.30000000000000004</v></c></row><row r="5"><c r="A5" s="1"><v>46086</v></c><c r="C5"><f>1+1</f><v>2</v></c></row></sheetData></worksheet>',
  };
  for (const pack of [true, false])
    it(`reads an Excel sheet (${pack ? "packed" : "stored"}), under its title`, async () => {
      const [sheet] = await readWorkbook(zip(book, pack));
      expect(sheet.name).toBe("R&D");
      expect(sheetToCsv(sheet)).toBe("date,item,price\n2026-03-04,Mug <big>,0.3\n2026-03-05,,2\n");
      expect((await openFile("x.xlsx", zip(book, pack))).table.rows).toHaveLength(2);
    });
  it("reads semicolons, old Windows text and a byte-order mark", async () => {
    expect(openText("a.csv", "\ufeffname;price\nAna;1,50\n").table.rows[0]).toEqual({ name: "Ana", price: "1.50" });
    const back = continental({ name: "a.csv", format: "csv", text: "", table: { columns: ["name", "price"], rows: [{ name: "Ana", price: 1234.5 }] } });
    expect(back.text).toBe("name;price\nAna;1234,5\n");
    expect((await openFile("a.csv", new Uint8Array([...Buffer.from("name,n\nJos"), 0xe9, ...Buffer.from(",1\n")]))).table.rows[0].name).toBe("José");
  });
  it("refuses what it can't read", async () => {
    await expect(openFile("a.pdf", new Uint8Array(Buffer.from("%PDF-1.7")))).rejects.toThrow(/Save it as/);
    await expect(openFile("a.xlsx", new Uint8Array([0x50, 0x4b, 3, 4, ...new Array(40).fill(0)]))).rejects.toThrow(/Excel/);
    expect(() => openText("a.csv", "a,b\n")).toThrow(/no rows/);
  });
});
