/**
 * Browser end-to-end check against the static export. Serves `out/` locally
 * at the build's configured base path, drives Chromium, and asserts no external
 * network requests. Set CAPTURE=1 to write deterministic screenshots to
 * docs/walkthrough/ for a later recorded walkthrough.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium } from "playwright-core";
import type { AddressInfo } from "node:net";
import { syntheticReviews } from "./bench-fixtures.ts";

const root = process.cwd();
const outDir = join(root, "out");
const REMOTE = process.env.E2E_BASE_URL?.replace(/\/$/, "") || "";
const configuredPath = process.env.PANGAEA_BASE_PATH ?? "/pangaea";
const basePath = configuredPath === "/" ? "" : configuredPath;
if (!REMOTE && !existsSync(join(outDir, "index.html"))) {
  console.error("e2e: run `npm run build` first, or set E2E_BASE_URL");
  process.exit(1);
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

const server = REMOTE ? null : createServer((req, res) => {
  let pathname = decodeURIComponent(new URL(req.url || "/", "http://localhost").pathname);
  if (basePath && pathname !== basePath && !pathname.startsWith(`${basePath}/`)) {
    res.writeHead(404); res.end(); return;
  }
  pathname = pathname.slice(basePath.length) || "/";
  if (pathname === "/") pathname = "/index.html";
  else if (!extname(pathname)) pathname += ".html";
  const file = join(outDir, pathname);
  if (!file.startsWith(outDir) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" });
  res.end(readFileSync(file));
});

if (server) await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server?.address();
if (!REMOTE && (!address || typeof address === "string")) throw new Error("e2e: no server address");
const base = REMOTE || `http://127.0.0.1:${(address as AddressInfo).port}`;
const allowedHost = new URL(base).hostname;

let browser;
try {
  try {
    browser = await chromium.launch({
      headless: true,
      ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }),
    });
  } catch {
    browser = await chromium.launch({ headless: true, channel: "msedge" });
  }
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const external: string[] = [];
  const posts: string[] = [];
  page.on("request", (req) => {
    const u = new URL(req.url());
    if (["http:", "https:"].includes(u.protocol) && u.hostname !== allowedHost) {
      external.push(req.url());
    }
    if (req.method() === "POST") posts.push(req.postData() || "");
  });

  const capture = process.env.CAPTURE === "1";
  if (capture) mkdirSync(join(root, "docs", "walkthrough"), { recursive: true });

  await page.goto(`${base}${basePath}/`, { waitUntil: "networkidle" });
  assert.match(await page.locator("h1").first().innerText(), /Know what/);
  console.log("PASS e2e: landing page renders");
  if (capture) await page.screenshot({ path: join(root, "docs", "walkthrough", "01-landing.png"), animations: "disabled" });

  await page.getByRole("link", { name: /Open workbench/ }).first().click();
  await page.waitForURL((url) => url.pathname.replace(/\/$/, "") === `${basePath}/workbench`);
  await page.getByRole("button", { name: /Demo data/ }).click();
  await page.getByText("Analysis complete").waitFor();
  const body = await page.locator("body").textContent() || "";
  assert.match(body, /Evidence ledger/);
  assert.match(body, /Review timing is uneven/);
  assert.match(body, /4\.18/);
  console.log("PASS e2e: workbench demo produces the evidence ledger");
  if (capture) await page.screenshot({ path: join(root, "docs", "walkthrough", "02-workbench.png"), animations: "disabled" });

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: /Export report/ }).click(),
  ]);
  const report = JSON.parse(readFileSync((await download.path())!, "utf8"));
  assert.equal(report.analysis.count, 20);
  assert.equal(report.analysis.cleanAverage, 4.18);
  assert.equal("score" in report.analysis, false);
  console.log("PASS e2e: exported report matches the on-screen analysis");

  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByLabel("Or load a local file").setInputFiles({
    name: "large-synthetic.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(syntheticReviews(20_000))),
  });
  await page.getByRole("status").getByText("Analyzing reviews…").waitFor();
  assert.equal(await page.getByRole("button", { name: /Export report/ }).isDisabled(), true);
  await page.getByRole("button", { name: /Cancel analysis/ }).click({ timeout: 4000 });
  await page.getByRole("status").getByText(/Analysis cancelled/).waitFor();
  const [retained] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: /Export report/ }).click(),
  ]);
  const afterCancel = JSON.parse(readFileSync((await retained.path())!, "utf8"));
  assert.deepEqual(afterCancel.analysis, report.analysis);
  console.log("PASS e2e: cancel a large local import on mobile and retain the prior report");

  const workerRequested = Promise.withResolvers<void>();
  const releaseWorker = Promise.withResolvers<void>();
  await page.route("**/turbopack-worker-*.js", async (route) => {
    workerRequested.resolve();
    await releaseWorker.promise;
    await route.continue();
  });
  const editor = page.getByRole("textbox", { name: "One review per line" });
  const manualText = "I edited these reviews while the file was loading.";
  try {
    await page.getByLabel("Or load a local file").setInputFiles({
      name: "pending.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("rating,text\n5,Original file contents"),
    });
    const running = page.getByRole("status").getByText("Analyzing reviews…");
    await running.waitFor();
    await Promise.race([
      workerRequested.promise,
      running.waitFor({ state: "hidden" }).then(() => { throw new Error("Import ended before its worker was held"); }),
    ]);
    await editor.fill(manualText);
    await page.getByRole("status").getByText(/Analysis cancelled/).waitFor({ timeout: 4000 });
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    releaseWorker.resolve();
  }
  const [retainedAfterEdit] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: /Export report/ }).click(),
  ]);
  assert.equal(await editor.inputValue(), manualText);
  assert.deepEqual(JSON.parse(readFileSync((await retainedAfterEdit.path())!, "utf8")).analysis, report.analysis);
  console.log("PASS e2e: editing during an import preserves the new text and prior report");

  // Regression: cancelling without an input change preserves the prior parse error;
  // cancelling via an input edit does not restore a stale parse error.
  await editor.fill("[{\"rating\": 5");
  await page.getByRole("button", { name: /^Analyze$/ }).click();
  const alert = page.locator("main p[role=\"alert\"]");
  await alert.waitFor();
  const parseErrorText = (await alert.textContent()) || "";
  assert.match(parseErrorText, /Invalid JSON/);

  const holdSameInput = Promise.withResolvers<void>();
  const releaseSameInput = Promise.withResolvers<void>();
  await page.route("**/turbopack-worker-*.js", async (route) => {
    holdSameInput.resolve();
    await releaseSameInput.promise;
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: /^Analyze$/ }).click();
    await page.getByRole("status").getByText("Analyzing reviews…").waitFor();
    await holdSameInput.promise;
    await page.getByRole("button", { name: /Cancel analysis/ }).click({ timeout: 4000 });
    await page.getByRole("status").getByText(/Analysis cancelled/).waitFor({ timeout: 4000 });
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    releaseSameInput.resolve();
  }
  await alert.waitFor();
  assert.equal((await alert.textContent()) || "", parseErrorText);
  console.log("PASS e2e: cancelling without input change preserves the prior parse error");

  // Regression: edit away from invalid input (clears stale error), restore original invalid input,
  // then rerun and cancel — the prior parse error must remain consistently restored.
  await editor.fill('[{"rating": 5}]');
  assert.equal(await alert.count(), 0);
  await editor.fill('[{"rating": 5');
  await alert.waitFor();
  assert.equal((await alert.textContent()) || "", parseErrorText);
  const holdRestoredInput = Promise.withResolvers<void>();
  const releaseRestoredInput = Promise.withResolvers<void>();
  await page.route("**/turbopack-worker-*.js", async (route) => {
    holdRestoredInput.resolve();
    await releaseRestoredInput.promise;
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: /^Analyze$/ }).click();
    await page.getByRole("status").getByText("Analyzing reviews…").waitFor();
    await holdRestoredInput.promise;
    await page.getByRole("button", { name: /Cancel analysis/ }).click({ timeout: 4000 });
    await page.getByRole("status").getByText(/Analysis cancelled/).waitFor({ timeout: 4000 });
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    releaseRestoredInput.resolve();
  }
  await alert.waitFor();
  assert.equal((await alert.textContent()) || "", parseErrorText);
  console.log("PASS e2e: cancelling rerun after edit and restore preserves the prior parse error");

  const holdChangedInput = Promise.withResolvers<void>();
  const releaseChangedInput = Promise.withResolvers<void>();
  await page.route("**/turbopack-worker-*.js", async (route) => {
    holdChangedInput.resolve();
    await releaseChangedInput.promise;
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: /^Analyze$/ }).click();
    await page.getByRole("status").getByText("Analyzing reviews…").waitFor();
    await holdChangedInput.promise;
    await editor.fill("5 | 2026-03-02 | alice | Valid replacement review.");
    await page.getByRole("status").getByText(/Analysis cancelled/).waitFor({ timeout: 4000 });
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    releaseChangedInput.resolve();
  }
  assert.equal(await alert.count(), 0);
  console.log("PASS e2e: cancelling after editing input does not restore stale parse error");

  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByLabel("Or load a local file").setInputFiles({
    name: "reviews.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("rating,date,author,text,verified\n5,2026-03-02,alice,Texture is light and absorbs in 20 seconds.,true"),
  });
  await page.waitForFunction(() => (document.body.textContent || "").includes("csv · local only"));
  const afterImport = await page.locator("body").textContent() || "";
  assert.match(afterImport, /csv · local only/);
  console.log("PASS e2e: local CSV file is parsed in the browser");

  assert.deepEqual(external, []);
  assert.ok(
    !posts.some((body) => /Texture is light|alice|2026-03-02/.test(body)),
    "imported review text was transmitted in a POST body",
  );
  console.log("PASS e2e: zero external network requests");
  console.log("PASS e2e: imported review text was not transmitted");
  console.log("e2e: 10 checks passed");
} finally {
  if (browser) await browser.close();
  if (server) await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
}
