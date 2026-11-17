import { describe, expect, it } from "vitest";
import { textTemplate } from "../../src/core/synth/crucible";
import { undefinedJudgment } from "../../src/core/synth/route";

describe("action argument repair", () => {
  it("quotes prose and turns {column} templates into concat()", () => {
    expect(textTemplate("Low Moisture Alert")).toBe("'Low Moisture Alert'");
    expect(textTemplate("Plant: {name} is dry")).toBe("concat('Plant: ', name, ' is dry')");
    expect(textTemplate("{odd col}!")).toBe("concat(`odd col`, '!')");
  });
  it("leaves valid expressions alone", () => {
    expect(textTemplate("concat('a', b)")).toBe("concat('a', b)");
    expect(textTemplate("title")).toBe("title");
  });
});

describe("undefined judgment words", () => {
  it("fires only when nothing in the request defines the judgment", () => {
    expect(undefinedJudgment("show me the best ones from scores.csv")).toBe("best");
    expect(undefinedJudgment("clean up the data")).toBe("clean up");
    expect(undefinedJudgment("keep rows older than 2024")).toBeUndefined();
    expect(undefinedJudgment("Tidy up cities.txt into one clean alphabetical list")).toBeUndefined();
    expect(undefinedJudgment("total sales per region")).toBeUndefined();
  });
});
