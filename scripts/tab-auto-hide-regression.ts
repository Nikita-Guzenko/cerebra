/** bun run check run --build bun scripts/tab-auto-hide-regression.ts
 * Uses a real isolated herdr and HTTP server. UI_EVIDENCE_DIR saves desktop/touch screenshots.
 * Matches the existing Ovis chat bar at Nikita's request, rather than adding a new app pattern.
 */
import "./test-herdr.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { chromePath } from "./chrome-path.ts";
import { createServer } from "../server/index.ts";
import { workspaceCreate, workspaceClose } from "../server/herdr/client.ts";
import { UsageService } from "../server/usage.ts";

assert.notEqual(process.env.HERDR_TEST_LIVE, "1", "Use the isolated test session.");
const root = mkdtempSync(join(tmpdir(), "ovis-tabs-"));
const evidence = process.env.UI_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });
let browser: Browser | undefined;
let server: ReturnType<typeof createServer> | undefined;
let workspace: string | undefined;
async function opacity(page: Page, expected: string): Promise<void> {
  await page.waitForFunction(value => {
    const header = document.querySelector(".tab-strip-row, .tab-strip:not(.tab-strip-row > .tab-strip)");
    return header !== null && getComputedStyle(header).opacity === value;
  }, expected);
}
async function shot(page: Page, name: string): Promise<void> {
  if (evidence) await page.screenshot({ path: join(evidence, `${name}.png`) });
}
try {
  const made = await workspaceCreate({ cwd: root, label: "ovis-tabs-test" });
  workspace = made.workspace.workspace_id;
  server = createServer({ port: 0, hostname: "127.0.0.1", token: "", stateDir: join(root, "state"), usage: new UsageService(undefined, []) });
  const origin = `http://127.0.0.1:${server.port}`;
  browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
  for (const touch of [false, true]) {
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: touch ? 390 : 1440, height: 900 }, hasTouch: touch });
    await context.addInitScript(() => {
      localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", paneRowVisible: true, defaultView: "terminal" }));
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${origin}/?pane=${encodeURIComponent(made.root_pane.pane_id)}`);
    const header = page.locator(".tab-strip-row, .tab-strip:not(.tab-strip-row > .tab-strip)");
    await header.waitFor();
    await page.mouse.move(700, 700);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await opacity(page, touch ? "1" : "0");
    const bounds = await header.boundingBox();
    assert(bounds && bounds.height > 0, "hidden header retains its hover target");
    const paneTop = await page.locator(".terminal-host").first().evaluate(el => el.getBoundingClientRect().top);
    await shot(page, touch ? "touch-visible" : "desktop-away");
    await header.hover();
    await opacity(page, "1");
    assert.equal(await page.locator(".terminal-host").first().evaluate(el => el.getBoundingClientRect().top), paneTop, "reveal does not shift the pane");
    await shot(page, touch ? "touch-hover" : "desktop-hover");
    const button = header.locator("button:visible").first();
    await page.mouse.move(700, 700);
    await button.focus();
    await opacity(page, "1");
    await page.keyboard.press("Tab");
    await opacity(page, "1");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await opacity(page, touch ? "1" : "0");
    await header.hover();
    await header.locator(".tab-strip-menu").click();
    // Phone menus use the existing modal sheet; desktop uses a menu popover.
    await page.getByRole(touch ? "dialog" : "menu").waitFor();
    await page.mouse.move(700, 700);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await opacity(page, "1");
    await shot(page, touch ? "touch-menu" : "desktop-menu");
    await page.keyboard.press("Escape");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await opacity(page, touch ? "1" : "0");
    await header.getByRole("tab", { selected: true }).dblclick();
    await header.locator(".tab-strip-rename").waitFor();
    await page.mouse.move(700, 700);
    await opacity(page, "1");
    await header.locator(".tab-strip-rename").focus();
    await page.keyboard.press("Escape");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await opacity(page, touch ? "1" : "0");
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await header.evaluate(el => getComputedStyle(el).transitionDuration), "0s");
    await page.reload();
    await header.waitFor();
    await page.mouse.move(700, 700);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await opacity(page, touch ? "1" : "0");
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`PASS: ${touch ? "touch" : "desktop"} tab row hover, focus, menu, stable layout, reduced motion and reload.`);
  }
} finally {
  await browser?.close();
  await server?.stop();
  if (workspace) await workspaceClose(workspace);
  rmSync(root, { recursive: true, force: true });
}
