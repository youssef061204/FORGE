import { expect, test } from "@playwright/test";

// No page may scroll sideways, on desktop or on a phone.
for (const path of ["/", "/tour", "/connectors", "/assistants", "/safety", "/scorecard", "/settings"]) {
  test(`${path} fits the screen`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator("#main")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
}

test("a finished build fits the screen", async ({ page }) => {
  await page.goto("/forge/tape-contacts-1");
  await page.getByRole("button", { name: "Skip to end" }).click();
  await expect(page.getByText("Permission passport")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});
