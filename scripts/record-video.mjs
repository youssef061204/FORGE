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
/** Plays one recorded build to its end, with a still of each stage worth showing. */
async function build(tape, names) {
  await page.goto(`${base}/forge/tape-${tape}`, { waitUntil: "networkidle" });
  await page.getByText("Provisional: the first draft to pass").waitFor({ timeout: 60000 }).catch(() => undefined);
  await settle(1500);
  await page.getByText("Under the hood").scrollIntoViewIfNeeded();
  await settle(2500);
  await still(names.preview);
  await page.getByText("PERMISSION PASSPORT", { exact: false }).first().waitFor({ timeout: 90000 });
  await settle(1000);
  await page.getByText("Limits:", { exact: false }).first().scrollIntoViewIfNeeded();
  await settle(3500);
  await still(names.passport);
}
await build(process.env.TAPE ?? "inbox-2", { preview: "preview", passport: "passport" });
await page.goto(`${base}/safety`, { waitUntil: "networkidle" });
await settle(1500);
await page.getByRole("button", { name: /all (fourteen|eleven)/i }).click();
await settle(9000);
await still("safety");
await page.goto(`${base}/scorecard`, { waitUntil: "networkidle" });
await settle(3000);
await still("scorecard");
await page.mouse.wheel(0, 700);
await settle(2500);
await context.close();
await browser.close();
const webm = readdirSync(out).find((f) => f.endsWith(".webm") && f !== "demo.webm");
if (webm) renameSync(join(out, webm), join(out, "demo.webm"));
if (ffmpeg) {
  execFileSync(ffmpeg, ["-y", "-i", join(out, "demo.webm"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "slow", "-crf", "26", "-movflags", "+faststart", "-an", join(out, "demo.mp4")], { stdio: "inherit" });
}
console.log("done", out);
