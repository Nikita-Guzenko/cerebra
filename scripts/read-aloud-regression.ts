/** Build first, then bun scripts/read-aloud-regression.ts. Uses isolated herdr and REAL Kokoro HTTP/WAV playback.
 * READ_ALOUD_WEBKIT_PATH optionally points to a compatible local WebKit pw_run.sh.
 * UI_EVIDENCE_DIR saves screenshots. Linux WebKit requires GStreamer WAV plugins.
 */
import "./test-herdr.ts";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium, webkit, type Browser } from "playwright-core";
import { chromePath } from "./chrome-path.ts";
import { createServer } from "../server/index.ts";
import { workspaceCreate, workspaceClose, herdrRpc } from "../server/herdr/client.ts";
import { UsageService } from "../server/usage.ts";
import { contentSecurityPolicy } from "../server/static.ts";

assert.notEqual(process.env.HERDR_TEST_LIVE, "1", "Use an isolated test session.");
const root = mkdtempSync(join(tmpdir(), "ovis-lewis-"));
const dist = resolve(process.env.VOICE_TEST_DIST || "dist");
const evidence = process.env.UI_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });
let server: ReturnType<typeof createServer> | undefined;
let browser: Browser | undefined;
let workspace: string | undefined;
async function until(check: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!await check()) { assert(Date.now() < deadline, `Timed out: ${label}`); await Bun.sleep(50); }
}
try {
  const made = await workspaceCreate({ cwd: root, label: "ovis-test-lewis" });
  workspace = made.workspace.workspace_id;
  const pane = made.root_pane.pane_id;
  await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "claude", state: "idle" });
  server = createServer({ port: 0, hostname: "127.0.0.1", token: "", stateDir: join(root, "state"), usage: new UsageService(undefined, []) });
  const origin = `http://127.0.0.1:${server.port}`;
  for (const engine of ["chromium", "webkit"] as const) {
    browser = engine === "chromium"
      ? await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox", "--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets"] })
      : await webkit.launch({ executablePath: process.env.READ_ALOUD_WEBKIT_PATH || undefined, headless: true });
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 },
      ...(engine === "webkit" ? { isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1" } : {}) });
    if (engine === "chromium") try { await context.grantPermissions(["local-network-access"]); } catch { /* older browser */ }
    await context.addInitScript(({ pane }) => {
      localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "chat" }));
      localStorage.setItem(`ovis:view:${pane}`, "chat");
      // 15 Nov 2026: deny only the first async clip play, then use real media playback.
      // This exercises Safari's gesture fallback without replacing audio or speech generation.
      const play = HTMLMediaElement.prototype.play;
      let denied = false;
      HTMLMediaElement.prototype.play = function () {
        if (!denied && this.src.startsWith("blob:")) {
          denied = true;
          return Promise.reject(new DOMException("A playback tap is required", "NotAllowedError"));
        }
        return play.call(this);
      };
    }, { pane });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => {
      // Match src/lib/uncaughtErrors.ts: the browser defers this layout notification one frame.
      if (!/^ResizeObserver loop (?:completed with undelivered notifications\.|limit exceeded)$/.test(error.message)) errors.push(error.message);
    });
    const shortAnswer = "Hello Nikita. This reply is spoken by Lewis.";
    const longAnswer = Array.from({ length: 9 }, (_, index) =>
      `Sentence ${index + 1} describes a different useful result, with enough detail to test ordered speech playback.`).join(" ");
    let answer = shortAnswer;
    let speechRequests = 0, failSpeech = false;
    let longRequests: string[] = [];
    let holdPrefetch = false, failPrefetch = false;
    let releasePrefetch: (() => void) | undefined;
    let heldPrefetch: Promise<void> | undefined;
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/read-aloud") {
        speechRequests++;
        const text: string = JSON.parse(route.request().postData()!).text;
        if (answer === shortAnswer) assert.equal(text, shortAnswer);
        else {
          longRequests.push(text);
          assert(answer.includes(text), "only complete sanitized reply fragments reach Kokoro");
          assert(text.length <= (longRequests.length === 1 ? 240 : 480), "bounded speech request");
          if (longRequests.length === 2 && failPrefetch) return route.abort();
          if (longRequests.length === 2 && holdPrefetch) {
            const gate = new Promise<void>(resolve => { releasePrefetch = resolve; });
            heldPrefetch = (async () => {
              const response = await route.fetch();
              await gate;
              try { await route.fulfill({ response }); } catch { /* Stop already aborted this real response. */ }
            })();
            return heldPrefetch;
          }
        }
        if (failSpeech) return route.abort();
        return route.continue();
      }
      if (url.pathname.includes("/pane/conversation")) return route.fulfill({ json: {
        pane_id: pane, source: "claude-transcript", history_id: "lewis-fixture", turns: [{ role: "assistant", ts: "2026-11-15T10:00:00Z", end_ts: "2026-11-15T10:00:00Z", parts: [
          { kind: "thinking", text: "Private reasoning must never be spoken." },
          { kind: "text", text: answer, phase: "final_answer" },
        ] }], truncated: false,
      } });
      const file = join(dist, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
      if (url.origin === origin && !/^\/(api|ws)(\/|$)/.test(url.pathname) && existsSync(file)) {
        const types: Record<string, string> = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
        return route.fulfill({ body: readFileSync(file), contentType: types[extname(file)] || "application/octet-stream",
          headers: { "content-security-policy": contentSecurityPolicy(origin) } });
      }
      return route.continue();
    });
    await page.goto(`${origin}/?pane=${encodeURIComponent(pane)}`);
    const listen = () => page.getByRole("button", { name: "Listen with Lewis", exact: true });
    await listen().waitFor();
    assert.equal(speechRequests, 0, "history never autoplays");
    await listen().click();
    await page.locator(".reply-audio audio").waitFor({ state: "attached" });
    await until(() => page.locator(".reply-audio audio").evaluate((node: HTMLAudioElement) => Number.isFinite(node.duration) && node.duration > 1), "real WAV decode");
    await page.getByRole("button", { name: "Tap to play", exact: true }).waitFor();
    await page.getByRole("button", { name: "Tap to play", exact: true }).click();
    await until(() => page.locator(".reply-audio audio").evaluate((node: HTMLAudioElement) => node.currentTime > 0.1), "real media playback advances");
    const duration = await page.locator(".reply-audio audio").evaluate((node: HTMLAudioElement) => { node.pause(); return node.duration; });
    assert.equal(await page.locator(".reply-audio audio").evaluate((node: HTMLAudioElement) => node.paused), true);
    if (evidence) await page.screenshot({ path: join(evidence, `lewis-${engine}-390.png`) });
    await page.getByRole("button", { name: "Stop audio", exact: true }).click();
    assert.equal(await page.locator(".reply-audio audio").count(), 0);
    failSpeech = true;
    await listen().click();
    await page.getByRole("alert").filter({ hasText: "Audio failed." }).waitFor();
    failSpeech = false;
    await listen().click();
    await until(() => page.locator(".reply-audio audio").evaluate((node: HTMLAudioElement) => Number.isFinite(node.duration) && node.duration > 1), "retry decodes real WAV");
    await page.getByRole("button", { name: "Stop audio", exact: true }).click();
    assert.equal(speechRequests, 3);
    answer = longAnswer;
    await page.reload();
    await listen().waitFor();
    await listen().click();
    await page.getByRole("button", { name: "Tap to play", exact: true }).waitFor();
    await page.getByRole("button", { name: "Tap to play", exact: true }).click();
    await until(async () => longRequests.length === 2 && await page.locator(".reply-audio audio").evaluate(
      (node: HTMLAudioElement) => node.currentTime > 0.1 && !node.ended), "one next request starts during first playback");
    assert(longRequests[0]!.length >= 150, "first clip avoids tiny generation requests");
    await page.locator(".reply-audio audio").evaluate((node: HTMLAudioElement) => {
      node.dataset.testPersistentPlayer = "yes";
      node.pause();
    });
    await Bun.sleep(200);
    assert.equal(longRequests.length, 2, "only one next clip is prefetched");
    const firstSource = await page.locator(".reply-audio audio").evaluate((node: HTMLAudioElement) => node.src);
    await page.locator(".reply-audio audio").evaluate(async (node: HTMLAudioElement) => {
      node.currentTime = node.duration - 0.05;
      await node.play();
    });
    await until(() => page.locator(".reply-audio audio").evaluate((node: HTMLAudioElement, previous: string) =>
      node.src !== previous && node.currentTime > 0.1, firstSource), "next real WAV plays after native ended event");
    assert.equal(await page.locator(".reply-audio audio").getAttribute("data-test-persistent-player"), "yes", "same Safari media element");
    await until(async () => longRequests.length === 3, "second playback prefetches exactly the third chunk");
    // Native completion, rather than synthetic ended events, advances every subsequent clip.
    while (longRequests.join(" ") !== longAnswer) {
      const source = await page.locator(".reply-audio audio").evaluate(async (node: HTMLAudioElement) => {
        node.currentTime = node.duration - 0.05; await node.play(); return node.src;
      });
      await until(() => page.locator(".reply-audio audio").evaluate((node: HTMLAudioElement, previous: string) =>
        node.src !== previous && node.currentTime > 0.1, source), "ordered later WAV transition");
    }
    assert.equal(longRequests.join(" "), longAnswer, "every sentence requested once and in order");
    await page.getByRole("button", { name: "Stop audio", exact: true }).click();

    longRequests = []; holdPrefetch = true;
    await listen().click();
    await until(async () => Boolean(releasePrefetch) && await page.locator(".reply-audio audio").evaluate(
      (node: HTMLAudioElement) => node.currentTime > 0.1 && !node.ended), "held real prefetch during playback");
    await page.getByRole("button", { name: "Stop audio", exact: true }).click();
    releasePrefetch!(); await heldPrefetch;
    await Bun.sleep(300);
    assert.equal(await page.locator(".reply-audio audio").count(), 0, "late stopped response cannot restart playback");
    assert.equal(longRequests.length, 2, "stop cancels the pending queue");

    longRequests = []; holdPrefetch = false; failPrefetch = true;
    await listen().click();
    await until(async () => longRequests.length === 2 && await page.locator(".reply-audio audio").evaluate(
      (node: HTMLAudioElement) => node.currentTime > 0.1 && !node.paused), "failed prefetch leaves current clip playing");
    assert.equal(await page.getByRole("alert").filter({ hasText: "Audio failed." }).count(), 0);
    await page.locator(".reply-audio audio").evaluate((node: HTMLAudioElement) => { node.currentTime = node.duration - 0.05; });
    await page.getByRole("alert").filter({ hasText: "Audio failed." }).waitFor();
    // Error state offers Listen to retry instead of Stop; prove recovery before cleanup.
    longRequests = []; failPrefetch = false;
    await listen().click();
    await until(() => page.locator(".reply-audio audio").evaluate((node: HTMLAudioElement) =>
      node.currentTime > 0.1 && !node.paused), "retry after failed prefetch plays again");
    await page.getByRole("button", { name: "Stop audio", exact: true }).click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no phone overflow");
    assert.deepEqual(errors, []);
    console.log(`PASS ${engine}: real Lewis WAV ${duration.toFixed(2)}s decodes and plays; blocked autoplay recovers after tap, pause/stop/retry, no history autoplay, mobile layout; bounded first clip, ordered one-clip prefetch, native transitions, stop/stale cancellation and deferred prefetch failure.`);
    await browser.close(); browser = undefined;
  }
} finally {
  await browser?.close(); await server?.stop();
  if (workspace) await workspaceClose(workspace);
  rmSync(root, { recursive: true, force: true });
}
