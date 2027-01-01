import { expect, test } from "@playwright/test";

// No page may scroll sideways, on desktop or on a phone.
for (const path of ["/", "/teach", "/tour", "/connectors", "/assistants", "/safety", "/scorecard", "/settings"]) {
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
  // An explanation opened from the page must be readable in full.
  await page.getByRole("button", { name: "permission", exact: true }).focus();
  const tip = page.getByRole("tooltip").filter({ hasText: "Exactly what an approved tool" });
  await expect(tip).toBeInViewport({ ratio: 1 });
});
