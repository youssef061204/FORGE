import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { TEACH_SAMPLES } from "../src/showcase/teach-samples";

const [cafe] = TEACH_SAMPLES;
const upload = (f: { name: string; text: string }) => ({ name: f.name, mimeType: "text/csv", buffer: Buffer.from(f.text) });

test("a finished report becomes a tool that works offline", async ({ page, context }, info) => {
  await page.goto("/teach");
  await page.getByLabel("What you started with", { exact: true }).setInputFiles(cafe.files.map(upload));
  await page.getByLabel("The report you made", { exact: true }).setInputFiles(upload(cafe.report));
  await page.getByRole("button", { name: "Find the rule" }).click();
  await expect(page.getByRole("heading", { name: "The rule" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("It gives all 5 lines of your report exactly.")).toBeVisible();
  // Best seller first, each time it asks.
  for (let k = 0; k < 4 && (await page.getByText("What should the report show?").count()); k++) {
    await page.getByRole("button", { name: "Answer 1" }).click();
    await expect(page.getByText("Checking what still fits")).toHaveCount(0, { timeout: 60_000 });
  }
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download the tool" }).click()]);
  const path = info.outputPath("tool.html");
  await download.saveAs(path);
  expect(readFileSync(path, "utf8")).not.toContain("2026-03-0");

  await context.setOffline(true);
  const tool = await context.newPage();
  const asked: string[] = [];
  tool.on("request", (r) => !/^(file|blob):/.test(r.url()) && asked.push(r.url()));
  await tool.goto(pathToFileURL(path).href);
  for (const [i, f] of cafe.next.entries()) await tool.locator("input[type=file]").nth(i).setInputFiles(upload(f));
  await expect(tool.getByText("“void” is new in “status”", { exact: false })).toBeVisible();
  const [made] = await Promise.all([tool.waitForEvent("download"), tool.locator("a.save").click()]);
  await made.saveAs(info.outputPath("made.csv"));
  expect(readFileSync(info.outputPath("made.csv"), "utf8").replace("\ufeff", "")).toBe(cafe.right);
  expect(asked).toEqual([]);
});

test("a typo in the report is found and put right", async ({ page }) => {
  await page.goto("/teach");
  await page.getByRole("button", { name: /A report with a typo/ }).click();
  await expect(page.getByText("One figure doesn't fit")).toBeVisible({ timeout: 90_000 });
  await page.getByRole("button", { name: "Correct it and go on" }).click();
  await expect(page.getByRole("heading", { name: "The rule" })).toBeVisible({ timeout: 60_000 });
});

test("a taught tool goes through review into the toolbox", async ({ page }) => {
  await page.goto("/teach");
  await page.getByRole("button", { name: /Hours and pay/ }).click();
  await expect(page.getByRole("heading", { name: "The rule" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Add to my toolbox" }).click();
  await expect(page).toHaveURL(/\/forge\/b_/);
  await expect(page.getByText("TAUGHT").first()).toBeVisible();
  await expect(page.getByText("Permission passport")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("review.png"), fullPage: true });
});
