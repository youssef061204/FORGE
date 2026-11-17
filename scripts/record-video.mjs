// Demo video and stills from a running showcase build (recorded tapes only).
//   node scripts/record-video.mjs <base-url> <out-dir> [ffmpeg-path]
// Writes demo.webm (+ demo.mp4 when ffmpeg is given) and PNG stills.
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";

const [base, out, ffmpeg] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: out, size: { width: 1440, height: 900 } }, colorScheme: "dark" });
const page = await context.newPage();
const still = (name) => page.screenshot({ path: join(out, `${name}.png`) });
const settle = (ms) => page.waitForTimeout(ms);

await page.goto(`${base}/`, { waitUntil: "networkidle" });
await settle(2500);
await still("home");
// A recorded live build: drafts, checks, agreement, proposed notifications.
await page.goto(`${base}/forge/tape-inbox-2`, { waitUntil: "networkidle" });
await page.waitForFunction(() => /approve|passport|permission/i.test(document.body.innerText), null, { timeout: 90000 }).catch(() => undefined);
await settle(6000);
await still("build");
await page.mouse.wheel(0, 700);
await settle(2500);
await still("preview");
await page.mouse.wheel(0, 900);
await settle(2500);
await still("passport");
// A file build too, with lineage.
await page.goto(`${base}/forge/tape-orders-2`, { waitUntil: "networkidle" });
await page.waitForFunction(() => /approve|passport|permission/i.test(document.body.innerText), null, { timeout: 90000 }).catch(() => undefined);
await settle(5000);
await page.mouse.wheel(0, 600);
await settle(2000);
await still("lineage");
for (const [path, name] of [["/connectors", "connectors"], ["/safety", "safety"], ["/scorecard", "scorecard"]]) {
  await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
  await settle(2500);
  await still(name);
  await page.mouse.wheel(0, 500);
  await settle(1500);
}
await context.close();
await browser.close();
const webm = readdirSync(out).find((f) => f.endsWith(".webm") && f !== "demo.webm");
if (webm) renameSync(join(out, webm), join(out, "demo.webm"));
if (ffmpeg) {
  execFileSync(ffmpeg, ["-y", "-i", join(out, "demo.webm"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "slow", "-crf", "26", "-movflags", "+faststart", "-an", join(out, "demo.mp4")], { stdio: "inherit" });
}
console.log("done", out);
