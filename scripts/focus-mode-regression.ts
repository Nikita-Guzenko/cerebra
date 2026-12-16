/** bun run check run --build bun scripts/focus-mode-regression.ts
 * Verifies Focus Mode across desktop (1440x900) and mobile (390x844) in both DeepSeek Harness ("dsh")
 * and Classic UI modes, across Chat and Terminal views:
 * - Hides the left sidebar, top header, tab strip, drawers, toolbars, and every UI button except .focus-restore.
 * - Keeps the clean composer text input usable in Chat view with zero extra buttons around or inside it.
 * - Restores all layout regions with 0px layout shift when toggled off.
 */
import "./test-herdr.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { createServer } from "../server/index.ts";
import { herdrRpc, tabCreate, workspaceClose, workspaceCreate } from "../server/herdr/client.ts";
import { UsageService } from "../server/usage.ts";
import { chromePath } from "./chrome-path.ts";

assert.notEqual(process.env.HERDR_TEST_LIVE, "1", "Use the isolated test session.");
const root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-focus-mode-")));
const evidence = process.env.UI_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });
const workspaces: string[] = [];
let server: ReturnType<typeof createServer> | undefined;
let browser: Browser | undefined;

async function shot(page: Page, name: string): Promise<void> {
  if (evidence) await page.screenshot({ path: join(evidence, `${name}.png`) });
}

const mockConversation = (paneId: string) => ({
  pane_id: paneId,
  agent: "codex",
  source: "codex-session",
  session_id: "sess-focus-mode-regression",
  has_more: true,
  metadata: {
    model: "gpt-5.4-codex",
    reasoning_effort: "high",
    context: { used: 148200, window: 258000 },
  },
  turns: Array.from({ length: 6 }, (_, idx) => [
    {
      id: `u${idx}`,
      role: "user",
      timestamp: `2026-12-13T18:${10 + idx}:00Z`,
      parts: [{ kind: "text", text: `Turn ${idx + 1}: Check Focus Mode distraction-free layout and full chrome hiding.` }],
    },
    {
      id: `a${idx}`,
      role: "assistant",
      timestamp: `2026-12-13T18:${10 + idx}:25Z`,
      started_at: `2026-12-13T18:${10 + idx}:02Z`,
      duration_ms: 23000,
      parts: [
        {
          kind: "text",
          text: idx === 5
            ? "Focus Mode hides the **left sidebar**, **top header**, **tab strip**, and **all buttons** except the corner Focus Mode toggle.\n\n```ts\nexport const focusModeClean = true;\n```"
            : `Verified step ${idx + 1} cleanly with zero layout shift on toggle off.`,
        },
      ],
    },
  ]).flat(),
});

const mockUsage = {
  updated_at: "2026-12-13T18:30:00Z",
  providers: [
    {
      id: "codex",
      key: "codex:fixture",
      name: "Codex",
      problem: null,
      windows: [
        { kind: "session", scope: null, used_percent: 42, resets_at: null, starts_at: null },
        { kind: "week", scope: null, used_percent: 68, resets_at: null, starts_at: null },
      ],
    },
  ],
};

try {
  const cwdA = join(root, "ovis-focus-alpha");
  const cwdB = join(root, "ovis-focus-beta");
  mkdirSync(cwdA);
  mkdirSync(cwdB);
  const wsA = await workspaceCreate({ cwd: cwdA, label: "Ovis Focus Alpha" });
  const wsB = await workspaceCreate({ cwd: cwdB, label: "Ovis Focus Beta" });
  workspaces.push(wsA.workspace.workspace_id, wsB.workspace.workspace_id);
  const paneA = wsA.root_pane.pane_id;
  const paneB = wsB.root_pane.pane_id;
  const tab2 = await tabCreate({ workspaceId: wsA.workspace.workspace_id, cwd: cwdA });
  const paneA2 = tab2.root_pane.pane_id;
  await herdrRpc("pane.report_agent", { pane_id: paneA, source: "manual", agent: "codex", state: "idle" });
  await herdrRpc("pane.report_agent", { pane_id: paneA2, source: "manual", agent: "codex", state: "idle" });
  await herdrRpc("pane.report_agent", { pane_id: paneB, source: "manual", agent: "codex", state: "idle" });

  server = createServer({
    port: 0,
    hostname: "127.0.0.1",
    token: "",
    stateDir: join(root, "state"),
    usage: new UsageService(undefined, []),
  });
  const origin = `http://127.0.0.1:${server.port}`;

  browser = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ["--no-sandbox", "--accept-lang=en-US"],
  });

  for (const uiMode of ["dsh", "classic"] as const) {
    // 1. Desktop 1440x900
    {
      const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: "en-US" });
      await ctx.addInitScript(({ ids, uiMode }) => {
        if (!sessionStorage.getItem("ovis_focus_init")) {
          sessionStorage.setItem("ovis_focus_init", "1");
          localStorage.setItem("ovis:settings", JSON.stringify({
            language: "en",
            uiMode,
            theme: "dark",
            palette: "codex",
            showUsage: true,
            showQuickReplies: true,
            showAgentProgress: true,
            showGoalProgress: true,
          }));
          for (const id of ids) localStorage.setItem(`ovis:view:${id}`, "chat");
        }
      }, { ids: [paneA, paneA2, paneB], uiMode });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/api/pane/conversation*", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mockConversation(paneA)) }));
      await page.route("**/api/usage*", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mockUsage) }));
      await page.route("**/api/project-board*", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ projects: null }) }));

      await page.goto(`${origin}/?pane=${encodeURIComponent(paneA)}`);
      await page.locator(".chat-reply-pattern").first().waitFor();
      await page.locator(".composer-surface.composer-card").waitFor();
      await page.locator(".tab-strip").waitFor();

      const pre = await page.evaluate(() => {
        const rect = (sel: string) => {
          const r = document.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
          return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
        };
        return {
          header: rect(".app-header"),
          sidebar: rect(".sidebar"),
          tabStrip: rect(".tab-strip"),
          pane: rect(".pane-column"),
          composer: rect(".composer-surface"),
        };
      });
      assert.ok(pre.sidebar.w >= 200, `desktop (${uiMode}): sidebar visible before Focus Mode (${pre.sidebar.w}px)`);
      assert.ok(pre.header.h >= 40, `desktop (${uiMode}): header visible before Focus Mode (${pre.header.h}px)`);
      assert.ok(pre.tabStrip.h >= 30, `desktop (${uiMode}): tab strip visible before Focus Mode (${pre.tabStrip.h}px)`);
      await shot(page, `desktop-1440-${uiMode}-before`);

      await page.locator(".app-header .pane-row-toggle").click();
      await page.locator(".focus-restore").waitFor();
      await shot(page, `desktop-1440-${uiMode}-focused`);

      const during = await page.evaluate(() => {
        const visible = (el: Element | null) => {
          if (!(el instanceof HTMLElement)) return false;
          const s = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
        };
        const allVisibleButtons = Array.from(document.querySelectorAll<HTMLElement>("button")).filter(visible);
        const pane = document.querySelector<HTMLElement>(".pane-column")!.getBoundingClientRect();
        const textarea = document.querySelector<HTMLElement>(".composer-text")!.getBoundingClientRect();
        return {
          headerVisible: visible(document.querySelector(".app-header")),
          sidebarVisible: visible(document.querySelector(".sidebar")),
          tabStripVisible: visible(document.querySelector(".tab-strip")),
          minimapVisible: visible(document.querySelector(".chat-minimap")),
          progressVisible: visible(document.querySelector(".progress-strip")),
          statuslineVisible: visible(document.querySelector(".composer-statusline")),
          pane: { x: Math.round(pane.x), y: Math.round(pane.y), w: Math.round(pane.width), h: Math.round(pane.height) },
          textareaVisible: textarea.width > 400 && textarea.height >= 24,
          buttons: allVisibleButtons.map((b) => ({ cls: b.className, label: b.getAttribute("aria-label") ?? b.textContent?.trim() })),
        };
      });

      assert.equal(during.headerVisible, false, `desktop (${uiMode}): header hidden`);
      assert.equal(during.sidebarVisible, false, `desktop (${uiMode}): left sidebar hidden`);
      assert.equal(during.tabStripVisible, false, `desktop (${uiMode}): tab strip hidden`);
      assert.equal(during.minimapVisible, false, `desktop (${uiMode}): turn minimap hidden`);
      assert.equal(during.progressVisible, false, `desktop (${uiMode}): progress strip hidden`);
      assert.equal(during.statuslineVisible, false, `desktop (${uiMode}): composer statusline hidden`);
      assert.deepEqual(during.pane, { x: 0, y: 0, w: 1440, h: 900 }, `desktop (${uiMode}): pane fills full 1440x900 viewport`);
      assert.equal(during.textareaVisible, true, `desktop (${uiMode}): clean composer textarea stays usable`);
      assert.deepEqual(during.buttons, [{ cls: "icon-button focus-restore", label: "Exit focus mode" }], `desktop (${uiMode}): sole visible button is Exit focus mode`);

      await page.locator(".focus-restore").click();
      await page.locator(".app-header").waitFor();
      await shot(page, `desktop-1440-${uiMode}-restored`);

      const post = await page.evaluate(() => {
        const rect = (sel: string) => {
          const r = document.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
          return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
        };
        return {
          header: rect(".app-header"),
          sidebar: rect(".sidebar"),
          tabStrip: rect(".tab-strip"),
          pane: rect(".pane-column"),
          composer: rect(".composer-surface"),
        };
      });
      assert.deepEqual(post, pre, `desktop (${uiMode}): zero layout shift after exiting Focus Mode`);
      assert.deepEqual(errors, [], `desktop (${uiMode}): zero page errors`);
      await ctx.close();
      console.log(`PASS desktop 1440x900 (${uiMode}): full chrome hide, sole button = focus-restore, 0px layout shift.`);
    }

    // 2. Mobile 390x844
    {
      const ctx = await browser.newContext({
        serviceWorkers: "block",
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        locale: "en-US",
      });
      await ctx.addInitScript(({ ids, uiMode }) => {
        if (!sessionStorage.getItem("ovis_focus_init")) {
          sessionStorage.setItem("ovis_focus_init", "1");
          localStorage.setItem("ovis:settings", JSON.stringify({
            language: "en",
            uiMode,
            theme: "dark",
            palette: "codex",
            showUsage: true,
            showQuickReplies: true,
          }));
          for (const id of ids) localStorage.setItem(`ovis:view:${id}`, "chat");
        }
      }, { ids: [paneA, paneA2, paneB], uiMode });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/api/pane/conversation*", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mockConversation(paneA)) }));
      await page.route("**/api/usage*", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mockUsage) }));
      await page.route("**/api/project-board*", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ projects: null }) }));

      await page.goto(`${origin}/?pane=${encodeURIComponent(paneA)}`);
      await page.locator(".chat-reply-pattern").first().waitFor();
      await page.locator(".composer-surface.composer-card").waitFor();
      await page.locator(".tab-strip").waitFor();

      const pre = await page.evaluate(() => {
        const rect = (sel: string) => {
          const r = document.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
          return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
        };
        return {
          header: rect(".app-header"),
          tabStrip: rect(".tab-strip"),
          pane: rect(".pane-column"),
          composer: rect(".composer-surface"),
        };
      });
      await shot(page, `mobile-390-${uiMode}-before`);

      await page.locator(".header-more-button").click();
      const moreSheet = page.getByRole("dialog", { name: "More", exact: true });
      await moreSheet.waitFor();
      await moreSheet.getByRole("button", { name: /Enter focus mode/ }).click();
      await page.locator(".focus-restore").waitFor();
      await page.waitForFunction(() => !document.querySelector("body > div[inert]"));
      await shot(page, `mobile-390-${uiMode}-focused`);

      const during = await page.evaluate(() => {
        const visible = (el: Element | null) => {
          if (!(el instanceof HTMLElement)) return false;
          const s = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
        };
        const allVisibleButtons = Array.from(document.querySelectorAll<HTMLElement>("button")).filter(visible);
        const pane = document.querySelector<HTMLElement>(".pane-column")!.getBoundingClientRect();
        const textarea = document.querySelector<HTMLElement>(".composer-text")!.getBoundingClientRect();
        const restore = document.querySelector<HTMLElement>(".focus-restore")!.getBoundingClientRect();
        return {
          docScrollW: document.documentElement.scrollWidth,
          headerVisible: visible(document.querySelector(".app-header")),
          sidebarVisible: visible(document.querySelector(".sidebar")),
          tabStripVisible: visible(document.querySelector(".tab-strip")),
          pane: { x: Math.round(pane.x), y: Math.round(pane.y), w: Math.round(pane.width), h: Math.round(pane.height) },
          textareaVisible: textarea.width > 300 && textarea.height >= 24,
          restore: { x: Math.round(restore.x), y: Math.round(restore.y), w: Math.round(restore.width), h: Math.round(restore.height) },
          buttons: allVisibleButtons.map((b) => ({ cls: b.className, label: b.getAttribute("aria-label") ?? b.textContent?.trim() })),
        };
      });

      assert.equal(during.docScrollW, 390, `mobile 390 (${uiMode}): zero horizontal overflow`);
      assert.equal(during.headerVisible, false, `mobile 390 (${uiMode}): header hidden`);
      assert.equal(during.sidebarVisible, false, `mobile 390 (${uiMode}): sidebar hidden`);
      assert.equal(during.tabStripVisible, false, `mobile 390 (${uiMode}): tab strip hidden`);
      assert.deepEqual(during.pane, { x: 0, y: 0, w: 390, h: 844 }, `mobile 390 (${uiMode}): pane fills full 390x844 viewport`);
      assert.ok(during.restore.w >= 44 && during.restore.h >= 44, `mobile 390 (${uiMode}): focus-restore >= 44x44 (${during.restore.w}x${during.restore.h})`);
      assert.equal(during.textareaVisible, true, `mobile 390 (${uiMode}): clean composer textarea stays usable`);
      assert.deepEqual(during.buttons, [{ cls: "icon-button focus-restore", label: "Exit focus mode" }], `mobile 390 (${uiMode}): sole visible button is Exit focus mode`);

      // Verify Terminal lens on mobile 390 in Focus Mode also hides KeyBar, ellipsis, and banners
      await page.goto(`${origin}/?pane=${encodeURIComponent(paneA)}&view=terminal`);
      await page.locator(".focus-restore").waitFor();
      await page.locator(".xterm").first().waitFor();
      const termButtons = await page.evaluate(() => {
        const visible = (el: Element | null) => {
          if (!(el instanceof HTMLElement)) return false;
          const s = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
        };
        return Array.from(document.querySelectorAll<HTMLElement>("button")).filter(visible).map((b) => b.className);
      });
      assert.deepEqual(termButtons, ["icon-button focus-restore"], `mobile 390 terminal (${uiMode}): sole visible button is Exit focus mode`);

      await page.goto(`${origin}/?pane=${encodeURIComponent(paneA)}&view=chat`);
      await page.locator(".focus-restore").waitFor();
      await page.locator(".chat-reply-pattern").first().waitFor();
      await page.locator(".focus-restore").click();
      await page.locator(".app-header").waitFor();
      await shot(page, `mobile-390-${uiMode}-restored`);

      const post = await page.evaluate(() => {
        const rect = (sel: string) => {
          const r = document.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
          return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
        };
        return {
          header: rect(".app-header"),
          tabStrip: rect(".tab-strip"),
          pane: rect(".pane-column"),
          composer: rect(".composer-surface"),
        };
      });
      assert.deepEqual(post, pre, `mobile 390 (${uiMode}): zero layout shift after exiting Focus Mode`);
      assert.deepEqual(errors, [], `mobile 390 (${uiMode}): zero page errors`);
      await ctx.close();
      console.log(`PASS mobile 390x844 (${uiMode}): full chrome hide in Chat & Terminal, sole button = focus-restore (44x44), 0px layout shift.`);
    }
  }
} finally {
  await browser?.close();
  await server?.stop();
  for (const id of workspaces) {
    try { await workspaceClose(id); } catch {}
  }
  rmSync(root, { recursive: true, force: true });
}
