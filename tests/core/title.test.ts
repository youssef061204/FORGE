import { describe, expect, it } from "vitest";
import { toolTitle } from "@/core/synth/crucible";

describe("a tool's name", () => {
  it("keeps the model's phrase", () => expect(toolTitle("Sum spending by category", "Total my spending.")).toBe("Sum spending by category"));
  it("uses the request when the model echoes its form", () => {
    for (const echo of ["needs", "missing", "email.send", "in-days.csv", "", undefined, 3]) expect(toolTitle(echo, "Total orders.csv by region. Save it.")).toBe("Total orders.csv by region");
  });
  it("never cuts a word in half", () => expect(toolTitle(undefined, "Draft a reply to each unread email from a customer, subject plus theirs")).toBe("Draft a reply to each unread email from a customer, subject"));
});
