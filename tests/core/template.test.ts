import { describe, expect, it } from "vitest";
import { argument } from "../../src/core/synth/repair";
import { undefinedJudgment } from "../../src/core/synth/route";

describe("action argument repair", () => {
  it("quotes prose and turns {column} templates into concat()", () => {
    expect(argument("Low Moisture Alert")).toBe("'Low Moisture Alert'");
    expect(argument("Plant: {name} is dry")).toBe("concat('Plant: ', name, ' is dry')");
    expect(argument("{odd col}!")).toBe("concat(`odd col`, '!')");
  });
  it("leaves valid expressions alone", () => {
    expect(argument("concat('a', b)")).toBe("concat('a', b)");
    expect(argument("title")).toBe("title");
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
