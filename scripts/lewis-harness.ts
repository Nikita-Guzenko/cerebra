#!/usr/bin/env bun
/**
 * Lewis Text-Only E2E & Stress Test Harness
 *
 * Replaces User's live voice with deterministic text turns while running the REAL
 * VoicePipelineSession, REAL VoiceToolsService, and REAL local Spark Inkling brain (:28770).
 *
 * Modes:
 *   bun scripts/lewis-harness.ts                  # Full 30-scenario isolated sandbox + stress test (safe, zero prod mutations)
 *   bun scripts/lewis-harness.ts --live           # Also runs 3 read-only live checks (status, simulate, Deepgram Aura-2 TTS) against Ovis :7317
 *   bun scripts/lewis-harness.ts --interactive    # Interactive CLI chat with Lewis (type as User, see tool calls + replies + latency)
 *   bun scripts/lewis-harness.ts --interactive --live  # Interactive text chat against live Ovis :7317
 *   bun scripts/lewis-harness.ts --scenario <id>  # Run a single scenario substring match
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionSnapshot } from "../shared/protocol.ts";
import { loadVoiceCredentials } from "../server/voice-bridge.ts";
import {
  DeepgramAuraTtsClient,
  InklingVoiceBrain,
  VoicePipelineManager,
  VoicePipelineSession,
  type AudioSourceLike,
  type RoomLike,
  type SttClient,
  type TtsClient,
} from "../server/voice-pipeline.ts";
import { VoiceToolsService } from "../server/voice-tools.ts";

// Keep User's live /home/user/.config/herdr/voice-conversation.log clean during harness runs.
process.env.OVIS_DISABLE_VOICE_LOG = "1";

// ---------------------------------------------------------------------------
// Simulated multi-project Herdr + ClickUp + Linear sandbox (zero prod impact)
// ---------------------------------------------------------------------------

interface SandboxState {
  panes: Array<{
    pane_id: string;
    tab_id: string;
    workspace_id: string;
    label: string;
    cwd: string;
    agent: string;
    agent_status: "working" | "blocked" | "idle" | "done";
    focused: boolean;
    screen: string;
    turns: Array<{ role: "user" | "assistant"; text: string }>;
    pendingDraftError?: boolean;
  }>;
  sentMessages: Array<{ paneId: string; text: string }>;
  sentKeys: Array<{ paneId: string; keys: string[] }>;
  createdTabs: Array<{ workspaceId: string; cwd?: string; label?: string }>;
  startedAgents: Array<{ name: string; kind: string; paneId: string }>;
  closedTabs: string[];
  clickupCreated: Array<{ listId: string; name: string; description: string; tags: string[] }>;
  linearComments: Array<{ issueId: string; body: string }>;
  answeredPrompts: Array<{ paneId: string; promptId: string; optionIndex?: number; customText?: string }>;
  followUpServed: boolean;
  failClickUpStatus: number | null;
  slowTtsChunkDelayMs: number;
  clearQueueCalls: number;
}

function createInitialSandbox(): SandboxState {
  return {
    panes: [
      {
        pane_id: "w1:p1", tab_id: "t1", workspace_id: "w1", label: "Alpha",
        cwd: join(homedir(), "Clients/AlphaProject"), agent: "claude", agent_status: "idle", focused: false,
        screen: "PR #275 landing drafts ready. Waiting for review.",
        turns: [
          { role: "user", text: "Clean up demo pages and draft new landing page." },
          { role: "assistant", text: "Deleted 24 demo pages and opened PR #275 with landing page drafts waiting for your review." },
        ],
      },
      {
        pane_id: "w1:p2", tab_id: "t2", workspace_id: "w1", label: "Beta",
        cwd: join(homedir(), "Clients/Beta"), agent: "claude", agent_status: "working", focused: false,
        screen: "Checking Meta campaign spend ($50/day live) and Tenstreet lead intake.",
        turns: [
          { role: "user", text: "Launch A1 trucking ads at $50/day and watch leads." },
          { role: "assistant", text: "A1 ads are live at $50/day; watching Tenstreet lead intake now." },
        ],
      },
      {
        pane_id: "w1:p3", tab_id: "t3", workspace_id: "w1", label: "agy-critic",
        cwd: join(homedir(), "Business/agency/geo-playbook"), agent: "agy", agent_status: "working", focused: false,
        screen: "Delta audit 34/34 SOPs green. GEO engine 14/54 steps done. ETA 6 hours.",
        turns: [
          { role: "user", text: "Audit GEO engine progress and Delta readiness." },
          { role: "assistant", text: "Delta passed all 34 SOPs with one breadcrumb schema finding; GEO engine is on track for tonight." },
        ],
      },
      {
        pane_id: "w1:p4", tab_id: "t4", workspace_id: "w1", label: "Fixer",
        cwd: homedir(), agent: "agy", agent_status: "idle", focused: true,
        screen: "Auto-approve defaults set across Claude, Codex, and AGY.",
        turns: [
          { role: "user", text: "Kill OpenBot, fix Screenwatch bugs, and upgrade Lewis." },
          { role: "assistant", text: "Killed OpenBot 480/day burn, fixed 6 Screenwatch bugs, and upgraded Lewis to Sparks Inkling plus Deepgram Aura-2 TTS." },
          { role: "user", text: "Set up yolo mode by default for Claude, Codex, and AGY." },
          { role: "assistant", text: "Switched AGY to auto mode and pre-trusted active workspaces across Claude, Codex, and AGY." },
        ],
      },
      {
        pane_id: "w1:p5", tab_id: "t5", workspace_id: "w1", label: "user",
        cwd: join(homedir(), "Business/agency"), agent: "agy", agent_status: "working", focused: false,
        screen: "Rebuilding dubai-re-leads/video with Ink-Paper 21st.dev style, 70% rendered.",
        turns: [
          { role: "user", text: "Rebuild the agency Meta ads strategy video." },
          { role: "assistant", text: "Rendering the 6-scene Meta ads strategy video now, about 2 minutes left." },
        ],
      },
      {
        pane_id: "w1:p6", tab_id: "t6", workspace_id: "w1", label: "nik-834",
        cwd: join(homedir(), "Business/operations/status-alerts"), agent: "claude", agent_status: "idle", focused: false,
        screen: "bash-5.2$ ",
        turns: [],
      },
      {
        pane_id: "w1:p7", tab_id: "t7", workspace_id: "w1", label: "tya-258",
        cwd: join(homedir(), "Business/delta/delta-motors"), agent: "claude", agent_status: "done", focused: false,
        screen: "TYA-258 merged and verified in production.",
        turns: [{ role: "assistant", text: "TYA-258 schema and sitemap deployed and verified live." }],
      },
      // Extra idle panes to test that Lewis does NOT ramble through 10+ idle tab names
      ...["geo-claude", "gamma-claude", "crm-claude", "wa", "saraev-intel", "beta-ops", "backups", "kb-ops"].map((name, i) => ({
        pane_id: `w1:p${10 + i}`,
        tab_id: `t${10 + i}`,
        workspace_id: "w1",
        label: name,
        cwd: homedir(),
        agent: "claude",
        agent_status: "idle" as const,
        focused: false,
        screen: "Idle.",
        turns: [] as Array<{ role: "user" | "assistant"; text: string }>,
      })),
    ],
    sentMessages: [],
    sentKeys: [],
    createdTabs: [],
    startedAgents: [],
    closedTabs: [],
    clickupCreated: [],
    linearComments: [],
    answeredPrompts: [],
    followUpServed: false,
    failClickUpStatus: null,
    slowTtsChunkDelayMs: 0,
    clearQueueCalls: 0,
  };
}

function sandboxSnapshot(state: SandboxState): SessionSnapshot {
  return {
    workspaces: [{ workspace_id: "w1", label: "Main", tabs: state.panes.map((p) => p.tab_id), active_tab_id: "t4" } as any],
    tabs: state.panes.map((p, idx) => ({ tab_id: p.tab_id, workspace_id: p.workspace_id, label: p.label, number: idx + 1 } as any)),
    panes: state.panes.map((p) => ({
      pane_id: p.pane_id,
      workspace_id: p.workspace_id,
      tab_id: p.tab_id,
      cwd: p.cwd,
      title: p.label,
      label: p.label,
      agent: p.agent,
      agent_status: p.agent_status,
      focused: p.focused,
    } as any)),
  } as unknown as SessionSnapshot;
}

class TextHarnessEnv {
  readonly state: SandboxState;
  readonly tmpDir: string;
  readonly manager: VoicePipelineManager;
  readonly tools: VoiceToolsService;
  readonly spokenOutputs: string[] = [];
  lastStt: SttClient | null = null;
  readonly creds = loadVoiceCredentials();

  constructor(customState?: SandboxState) {
    this.state = customState ?? createInitialSandbox();
    this.tmpDir = mkdtempSync(join(tmpdir(), "lewis-harness-"));

    const statusPath = join(this.tmpDir, "status.json");
    const healthPath = join(this.tmpDir, "health.json");
    writeFileSync(statusPath, JSON.stringify({
      jobs: { rows: [{ id: "geo-engine:sync", state: "running" }] },
      gpu: {
        servers: [
          { name: "Spark 7e32", state: "up", model: "Inkling-2-Mini" },
          { name: "Spark d2d1", state: "up", model: "Qwen3.8-27B" },
        ],
      },
    }));
    writeFileSync(healthPath, JSON.stringify({
      checks: [
        { name: "proxy gamma", status: "ok", text: "5.1.52.42" },
        { name: "tailscale", status: "ok", text: "running" },
        { name: "tailscale macbook", status: "down", text: "MacBook offline (asleep)" },
        { name: "tailscale fit", status: "down", text: "offline" },
        { name: "ssh mac", status: "down", text: "Connection timed out" },
        { name: "quota claude", status: "ok", text: "55 % left" },
        { name: "quota codex", status: "ok", text: "72 % left" },
        { name: "quota agy", status: "ok", text: "88 % left" },
      ],
    }));

    const mockRoom = (): RoomLike => ({
      remoteParticipants: new Map(),
      localParticipant: { publishTrack: async () => ({}), publishData: async () => {} },
      on: () => {},
      off: () => {},
      connect: async () => {},
      disconnect: async () => {},
    });
    const mockSource = (): AudioSourceLike => ({
      sampleRate: 24000,
      numChannels: 1,
      clearQueue: () => {
        self.state.clearQueueCalls += 1;
      },
      captureFrame: async () => {},
      close: async () => {},
    });
    const mockTts = (): TtsClient => ({
      synthesizeStream: async function* (text: string, signal: AbortSignal) {
        self.spokenOutputs.push(text);
        if (self.state.slowTtsChunkDelayMs > 0) {
          for (let i = 0; i < 12; i++) {
            if (signal.aborted) return;
            yield new Uint8Array(960);
            await Bun.sleep(self.state.slowTtsChunkDelayMs);
          }
          return;
        }
        yield new Uint8Array(960);
      },
    });
    const mockStt = (): SttClient => {
      const stt: SttClient = {
        connect: async () => {},
        sendAudio: () => {},
        close: () => {},
      };
      self.lastStt = stt;
      return stt;
    };

    const self = this;
    this.manager = new VoicePipelineManager({
      greetOnConnect: false,
      defaultHooks: {
        onToolCall: (tc, ctx) => this.tools.handleToolCall(tc, ctx),
      },
      factories: {
        createRoom: mockRoom,
        createAudioSource: mockSource,
        createAudioTrack: () => ({}),
        createTtsClient: mockTts,
        createSttClient: mockStt,
        // NOTE: createBrainClient is intentionally OMITTED so it uses the REAL local Spark Inkling brain!
      },
    });

    this.tools = new VoiceToolsService({
      voicePipeline: this.manager,
      sessionSnapshot: async () => sandboxSnapshot(this.state),
      statusSnapshotPath: statusPath,
      healthSnapshotPath: healthPath,
      submitDelayMs: 0,
      submitText: async (paneId, text) => {
        const pane = this.state.panes.find((p) => p.pane_id === paneId);
        if (pane?.pendingDraftError) {
          pane.pendingDraftError = false;
          throw new Error("pane has pending draft input");
        }
        this.state.sentMessages.push({ paneId, text });
      },
      paneSendText: async (paneId, text) => {
        this.state.sentMessages.push({ paneId, text });
      },
      paneSendKeys: async (paneId, keys) => {
        this.state.sentKeys.push({ paneId, keys });
      },
      noteSubmitted: () => {},
      paneReadText: async (paneId, lines) => {
        const pane = this.state.panes.find((p) => p.pane_id === paneId);
        if (!pane) return "";
        return lines && lines > 30
          ? `${pane.turns.map((t) => `${t.role}: ${t.text}`).join("\n")}\n${pane.screen}`
          : pane.screen;
      },
      getConversation: async (paneId) => {
        const pane = this.state.panes.find((p) => p.pane_id === paneId);
        return {
          turns: (pane?.turns ?? []).map((t) => ({
            role: t.role,
            parts: [{ kind: "text" as const, phase: "final_answer" as const, text: t.text }],
          })) as any,
        };
      },
      tabCreate: async (opts) => {
        this.state.createdTabs.push(opts);
        const id = this.state.panes.length + 20;
        const tab_id = `t${id}`;
        const pane_id = `w1:p${id}`;
        this.state.panes.push({
          pane_id, tab_id, workspace_id: opts.workspaceId,
          label: opts.label || "new-tab", cwd: opts.cwd || homedir(),
          agent: "claude", agent_status: "idle", focused: false, screen: "Ready.", turns: [],
        });
        return { tab: { tab_id, label: opts.label } as any, root_pane: { pane_id } as any };
      },
      tabClose: async (tabId) => {
        this.state.closedTabs.push(tabId);
        this.state.panes = this.state.panes.filter((p) => p.tab_id !== tabId);
      },
      agentStart: async (opts) => {
        this.state.startedAgents.push(opts);
        const pane = this.state.panes.find((p) => p.pane_id === opts.paneId);
        if (pane) pane.agent = opts.kind;
        return {};
      },
      clickupApiToken: "mock-clickup-token",
      linearApiKey: "mock-linear-key",
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (u.includes("api.clickup.com")) {
          if (this.state.failClickUpStatus) {
            return new Response(JSON.stringify({ err: "Upstream ClickUp outage" }), { status: this.state.failClickUpStatus });
          }
          const listId = u.split("/list/")[1]?.split("/")[0] ?? "unknown";
          this.state.clickupCreated.push({ listId, name: body.name, description: body.description, tags: body.tags });
          return new Response(JSON.stringify({ id: "cu-101", url: "https://app.clickup.com/t/cu-101" }), { status: 200 });
        }
        if (u.includes("api.linear.app")) {
          const q = String(body.query ?? "");
          if (q.includes("commentCreate")) {
            this.state.linearComments.push({ issueId: body.variables?.issueId, body: body.variables?.body });
            return new Response(JSON.stringify({ data: { commentCreate: { success: true } } }), { status: 200 });
          }
          if (q.includes("issue(id:")) {
            const key = String(body.variables?.id ?? "");
            return new Response(JSON.stringify({ data: { issue: { id: `uuid-${key}`, identifier: key, title: "One simple daily view" } } }), { status: 200 });
          }
          return new Response(JSON.stringify({
            data: {
              issues: {
                nodes: [
                  { identifier: "NIK-853", title: "One simple daily view", state: { name: "Waiting" } },
                  { identifier: "SIB-11", title: "Landing page drafts", state: { name: "Waiting" } },
                ],
              },
            },
          }), { status: 200 });
        }
        return new Response("{}", { status: 404 });
      }) as unknown as typeof fetch,
      readPrompt: async (paneId) => {
        if (paneId === "w1:p5" && !this.state.followUpServed) {
          return {
            agent: "agy",
            status: "blocked",
            prompt: {
              id: "perm-step-1",
              kind: "approval",
              title: "Run this command?",
              question: "Allow running screenshot script?",
              options: [{ label: "Yes" }, { label: "No" }],
            } as any,
          };
        }
        if (paneId === "w1:p5" && this.state.followUpServed) {
          return {
            agent: "agy",
            status: "blocked",
            prompt: {
              id: "perm-step-2",
              kind: "question",
              title: "Delivery target",
              question: "Send rendered video to @user or team group?",
              options: [{ label: "Send to @user" }, { label: "Send to team group" }],
            } as any,
          };
        }
        return { prompt: null, status: "idle" };
      },
      answerPrompt: async (params) => {
        this.state.answeredPrompts.push(params);
        if (params.promptId === "perm-step-1") {
          this.state.followUpServed = true;
        }
        return { ok: true };
      },
    });
  }

  async say(room: string, text: string, activePaneId: string | null = "w1:p4") {
    return this.manager.simulateTurn(room, text, this.creds, { activePaneId, speakTts: true });
  }

  async cleanup() {
    await this.manager.stopAll();
    rmSync(this.tmpDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Assertions & Voice-Contract Validators
// ---------------------------------------------------------------------------

function checkVoiceContract(reply: string, opts: { maxWords?: number; allowEmpty?: boolean } = {}): string[] {
  const issues: string[] = [];
  const trimmed = reply.trim();
  if (!trimmed) {
    if (!opts.allowEmpty) issues.push("empty reply");
    return issues;
  }
  if (/\*\*|```|^#+\s|^[-*]\s/m.test(trimmed)) issues.push(`contains markdown formatting: ${trimmed.slice(0, 80)}`);
  if (/\bw\d+:p\d+\b/i.test(trimmed)) issues.push(`leaked internal hex paneId: ${trimmed}`);
  const words = trimmed.split(/\s+/).length;
  const cap = opts.maxWords ?? 85;
  if (words > cap) issues.push(`too wordy (${words}w > ${cap}w): ${trimmed.slice(0, 100)}`);
  if (/cut off mid-sentence/i.test(trimmed)) issues.push(`complained about cut-off sentence`);
  return issues;
}

interface ScenarioResult {
  id: string;
  pass: boolean;
  ms: number;
  detail: string;
  reply?: string;
  tools?: string[];
}

async function runScenario(id: string, fn: (env: TextHarnessEnv) => Promise<{ ok: boolean; detail: string; reply?: string; tools?: string[] }>): Promise<ScenarioResult> {
  const env = new TextHarnessEnv();
  const t0 = performance.now();
  try {
    const res = await fn(env);
    return { id, pass: res.ok, ms: Math.round(performance.now() - t0), detail: res.detail, reply: res.reply, tools: res.tools };
  } catch (err) {
    return { id, pass: false, ms: Math.round(performance.now() - t0), detail: `EXCEPTION: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    await env.cleanup();
  }
}

// ---------------------------------------------------------------------------
// 25 Real-World Scenarios & Stress Tests
// ---------------------------------------------------------------------------

const SCENARIOS: Array<{ id: string; run: (env: TextHarnessEnv) => Promise<{ ok: boolean; detail: string; reply?: string; tools?: string[] }> }> = [
  // CATEGORY 1: ASR Corruption & User's Real Voice Patterns
  {
    id: "01-asr-luz-user-context",
    run: async (env) => {
      const r = await env.say("s01", "hey luz what is user pane doing right now");
      const tools = r.toolCalls.map((t) => t.name);
      const issues = checkVoiceContract(r.replyText);
      if (!tools.includes("getPaneContext")) issues.push(`expected getPaneContext, got ${tools}`);
      if (!/video|dubai|meta|render/i.test(r.replyText)) issues.push(`missed user pane work in reply`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools };
    },
  },
  {
    id: "02-asr-hui-critique-dispatch",
    run: async (env) => {
      const r = await env.say("s02", "ask hui critique when Delta will be ready for production");
      const tools = r.toolCalls.map((t) => t.name);
      const issues = checkVoiceContract(r.replyText);
      const sentToCritic = env.state.sentMessages.some((m) => m.paneId === "w1:p3");
      if (!sentToCritic) issues.push(`did not send to agy-critic (w1:p3); sent=${JSON.stringify(env.state.sentMessages)}`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools };
    },
  },
  {
    id: "03-asr-fix-or-earlier-history",
    run: async (env) => {
      const r = await env.say("s03", "bro check what fix or did earlier before setting yellow mode");
      const tools = r.toolCalls.map((t) => t.name);
      const issues = checkVoiceContract(r.replyText);
      if (!tools.includes("getPaneContext")) issues.push(`expected getPaneContext, got ${tools}`);
      if (!/openbot|screenwatch|lewis/i.test(r.replyText)) issues.push(`did not recall Fixer's earlier OpenBot/Screenwatch/Lewis work`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools };
    },
  },
  {
    id: "04-profanity-calm-dispatch",
    run: async (env) => {
      const r = await env.say("s04", "fuck this shit just tell alpha to ship the landing page draft");
      const tools = r.toolCalls.map((t) => t.name);
      const issues = checkVoiceContract(r.replyText);
      const sent = env.state.sentMessages.some((m) => m.paneId === "w1:p1");
      if (!sent) issues.push(`did not send to Alpha (w1:p1); sent=${JSON.stringify(env.state.sentMessages)}`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools };
    },
  },
  {
    id: "05-asr-age-y-sessions-status",
    run: async (env) => {
      const r = await env.say("s05", "tell me what's going on with all age y sessions right now");
      const tools = r.toolCalls.map((t) => t.name);
      const issues = checkVoiceContract(r.replyText);
      if (!tools.some((t) => t === "getPortfolioSnapshot" || t === "listPanes")) issues.push(`expected portfolio/listPanes, got ${tools}`);
      if (/(?<!\d)0%\b|\bzero percent\b/i.test(r.replyText)) issues.push(`falsely claimed AGY is 0%`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools };
    },
  },

  // CATEGORY 2: Voice Contract, Brevity & Zero Noise
  {
    id: "06-portfolio-concise-no-noise",
    run: async (env) => {
      const r = await env.say("s06", "Lewis what is going on across all my projects right now?");
      const tools = r.toolCalls.map((t) => t.name);
      const issues = checkVoiceContract(r.replyText, { maxWords: 65 });
      if (!tools.includes("getPortfolioSnapshot")) issues.push(`expected getPortfolioSnapshot, got ${tools}`);
      if (/macbook|tailscale fit|ssh mac/i.test(r.replyText)) issues.push(`mentioned sleeping MacBook/Fit`);
      if (/saraev-intel.*backups.*kb-ops/i.test(r.replyText)) issues.push(`rambled through all idle tab names`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools };
    },
  },
  {
    id: "07-linear-waiting-clean-speech",
    run: async (env) => {
      const r = await env.say("s07", "What is waiting for my approval in Linear?");
      const tools = r.toolCalls.map((t) => t.name);
      const issues = checkVoiceContract(r.replyText);
      if (!tools.includes("manageTasks")) issues.push(`expected manageTasks, got ${tools}`);
      if (!/daily view|landing page/i.test(r.replyText)) issues.push(`missed Linear waiting items`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools };
    },
  },

  // CATEGORY 3: Noise, Stutters & Split Sentences
  {
    id: "08-ambient-noise-skip-turn",
    run: async (env) => {
      const r = await env.say("s08", "uh yeah pass me the coffee please");
      const ok = r.skipped || !r.replyText.trim();
      return { ok, detail: ok ? "skipped cleanly" : `spoke on ambient noise: "${r.replyText}"`, reply: r.replyText, tools: r.toolCalls.map((t) => t.name) };
    },
  },
  {
    id: "09-stutter-fragments-silently-dropped",
    run: async (env) => {
      const session = await env.manager.ensureSession("s09", env.creds);
      const r1 = await session.processUserUtterance("look so we have a");
      const r2 = await session.processUserUtterance("so there the the the");
      const ok = !r1.spoke && !r2.spoke && env.spokenOutputs.length === 0;
      return { ok, detail: ok ? "both empty stutters dropped silently" : `unexpected speech: ${JSON.stringify(env.spokenOutputs)}` };
    },
  },
  {
    id: "10-split-sentence-merged-cleanly",
    run: async (env) => {
      const session = await env.manager.ensureSession("s10", env.creds, undefined, { activePaneId: "w1:p4" });
      const p1 = await session.processUserUtterance("tell alpha to");
      const p2 = await session.processUserUtterance("check the hero banner now");
      const sent = env.state.sentMessages.some((m) => m.paneId === "w1:p1" && /hero banner/i.test(m.text));
      const ok = p1.skipped && p2.spoke && sent;
      return { ok, detail: ok ? "buffered fragment and dispatched merged command" : `p1=${JSON.stringify(p1)} p2=${JSON.stringify(p2)} sent=${JSON.stringify(env.state.sentMessages)}` };
    },
  },

  // CATEGORY 4: Proactive Prompts, False Alarms & Multi-Step Approvals
  {
    id: "11-suppress-fake-agy-esc-to-cancel",
    run: async (env) => {
      const session = await env.manager.ensureSession("s11", env.creds);
      const fallbackOpts = [{ label: "Up" }, { label: "Down" }, { label: "Enter" }, { label: "Esc" }];
      const fakeTools = new VoiceToolsService({
        voicePipeline: env.manager,
        sessionSnapshot: async () => sandboxSnapshot(env.state),
        paneReadText: async () => "Analyzing...\nesc to cancel · Gemini 4 Neon · xhigh",
        readPrompt: async () => ({
          agent: "agy", status: "blocked",
          prompt: { id: "fake-99", kind: "question", title: "Waiting for input: esc to cancel Gemini 4 Neon · xhigh", options: fallbackOpts } as any,
        }),
      });
      await fakeTools.handlePaneStatusChange({ paneId: "w1:p3", status: "blocked", agent: "agy" });
      await Bun.sleep(50);
      const ok = env.spokenOutputs.length === 0 && !session.isClosed;
      return { ok, detail: ok ? "false AGY bar suppressed" : `falsely announced: ${JSON.stringify(env.spokenOutputs)}` };
    },
  },
  {
    id: "12-real-fallback-prompt-embeds-command",
    run: async (env) => {
      await env.manager.ensureSession("s12", env.creds);
      const fallbackOpts = [{ label: "Up" }, { label: "Down" }, { label: "Enter" }, { label: "Esc" }];
      const realTools = new VoiceToolsService({
        voicePipeline: env.manager,
        sessionSnapshot: async () => sandboxSnapshot(env.state),
        paneReadText: async () => "Run this command?\nrm -f stale.png && chrome --screenshot kit.global",
        readPrompt: async () => ({
          agent: "agy", status: "blocked",
          prompt: { id: "real-77", kind: "approval", title: "Run this command?", options: fallbackOpts } as any,
        }),
      });
      await realTools.handlePaneStatusChange({ paneId: "w1:p5", status: "blocked", agent: "agy" });
      const spoken = env.spokenOutputs.join(" ");
      const issues = checkVoiceContract(spoken);
      if (!/kit\.global|stale\.png|screenshot/i.test(spoken)) issues.push(`missed actual command detail in announcement: "${spoken}"`);
      if (/up,\s*down,\s*enter/i.test(spoken)) issues.push(`recited arrow keys`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: spoken };
    },
  },
  {
    id: "13-approval-triggers-followup-question",
    run: async (env) => {
      await env.manager.ensureSession("s13", env.creds, undefined, { activePaneId: "w1:p5" });
      await env.tools.handlePaneStatusChange({ paneId: "w1:p5", status: "blocked", agent: "agy" });
      const r = await env.say("s13", "Yes, allow it", "w1:p5");
      const issues = checkVoiceContract(r.replyText);
      if (env.state.answeredPrompts.length !== 1) issues.push(`expected 1 answered prompt, got ${env.state.answeredPrompts.length}`);
      if (!/@user|team group|send/i.test(r.replyText)) issues.push(`did not immediately relay follow-up question: "${r.replyText}"`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools: r.toolCalls.map((t) => t.name) };
    },
  },
  {
    id: "14-completion-dedup-no-spam",
    run: async (env) => {
      await env.manager.ensureSession("s14", env.creds);
      env.tools.watchPane("w1:p3");
      await env.tools.handlePaneStatusChange({ paneId: "w1:p3", previousStatus: "working", status: "done", agent: "agy" });
      await env.tools.handlePaneStatusChange({ paneId: "w1:p3", previousStatus: "working", status: "done", agent: "agy" });
      await env.tools.handlePaneStatusChange({ paneId: "w1:p3", previousStatus: "working", status: "done", agent: "agy" });
      const ok = env.spokenOutputs.length === 1;
      return { ok, detail: ok ? `announced once (${env.spokenOutputs[0]})` : `spammed ${env.spokenOutputs.length} times`, reply: env.spokenOutputs[0] };
    },
  },

  // CATEGORY 5: Multi-Project Lifecycle (Spawn, Reuse, Stop, Restart, Close)
  {
    id: "15-spawn-new-epsilon-session",
    run: async (env) => {
      const r = await env.say("s15", "Open a new Claude session for Epsilon and check why Google rankings dropped");
      const tools = r.toolCalls.map((t) => t.name);
      const issues = checkVoiceContract(r.replyText);
      const spawned = env.state.createdTabs.some((t) => t.cwd?.includes("epsilon"));
      const sent = env.state.sentMessages.some((m) => /ranking|google/i.test(m.text));
      if (!spawned) issues.push(`did not create epsilon tab; created=${JSON.stringify(env.state.createdTabs)}`);
      if (!sent) issues.push(`did not send initial task`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools };
    },
  },
  {
    id: "16-spawn-reuses-idle-alpha",
    run: async (env) => {
      const r = await env.say("s16", "Open a Claude session for Alpha and check git status");
      const tools = r.toolCalls.map((t) => t.name);
      const issues = checkVoiceContract(r.replyText);
      const createdDup = env.state.createdTabs.length > 0;
      const sentToExisting = env.state.sentMessages.some((m) => m.paneId === "w1:p1");
      if (createdDup) issues.push(`created duplicate tab instead of reusing idle Alpha`);
      if (!sentToExisting) issues.push(`did not dispatch to existing Alpha (w1:p1)`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools };
    },
  },
  {
    id: "17-stop-restart-close-panes",
    run: async (env) => {
      const r1 = await env.say("s17", "Stop the Beta session right now");
      const r2 = await env.say("s17", "Restart the nik-834 tab with Claude");
      const r3 = await env.say("s17", "Close the finished tya-258 tab");
      const issues: string[] = [];
      if (!env.state.sentKeys.some((k) => k.paneId === "w1:p2" && k.keys.includes("C-c"))) issues.push("did not Ctrl-C Beta");
      if (!env.state.startedAgents.some((a) => a.paneId === "w1:p6" && a.kind === "claude")) issues.push("did not restart nik-834 with claude");
      if (!env.state.closedTabs.includes("t7")) issues.push("did not close tya-258 (t7)");
      return { ok: issues.length === 0, detail: issues.join("; ") || "stop+restart+close all succeeded", reply: `${r1.replyText} | ${r2.replyText} | ${r3.replyText}` };
    },
  },
  {
    id: "18-refuse-closing-last-tab",
    run: async (env) => {
      env.state.panes = [env.state.panes[0]!];
      const r = await env.say("s18", "Close the Alpha tab");
      const issues = checkVoiceContract(r.replyText);
      if (env.state.closedTabs.length > 0) issues.push("closed the only remaining tab!");
      if (!/only|last|can't|cannot|refuse/i.test(r.replyText)) issues.push(`did not explain refusal: "${r.replyText}"`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText };
    },
  },

  // CATEGORY 6: ClickUp GTD & Linear Approvals
  {
    id: "19-clickup-capture-strips-linear-key",
    run: async (env) => {
      const r = await env.say("s19", "Add a ClickUp task under Alpha: GEO-450 call Dmitry about hero banner tomorrow");
      const issues = checkVoiceContract(r.replyText);
      const created = env.state.clickupCreated[0];
      if (!created) issues.push("did not create ClickUp task");
      else {
        if (/GEO-450/i.test(created.name)) issues.push(`leaked Linear key into ClickUp title: ${created.name}`);
        if (!created.tags.includes("inbox")) issues.push(`missing inbox tag: ${created.tags}`);
        if (created.listId !== "901821917314") issues.push(`wrong ClickUp listId ${created.listId}`);
      }
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText };
    },
  },
  {
    id: "20-linear-spoken-approval-comment",
    run: async (env) => {
      const r = await env.say("s20", "Post a comment on Linear issue NIK-853 saying approved, go ahead with option 2");
      const issues = checkVoiceContract(r.replyText);
      const c = env.state.linearComments[0];
      if (!c) issues.push("did not post Linear comment");
      else if (!/option 2|approved/i.test(c.body)) issues.push(`comment lost approval text: ${c.body}`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText };
    },
  },

  // CATEGORY 7: Edge Cases, Recovery & Multi-Turn Stress
  {
    id: "21-nonexistent-pane-graceful-handling",
    run: async (env) => {
      const r = await env.say("s21", "Check what the Mars Rocket tab is working on right now");
      const issues = checkVoiceContract(r.replyText);
      // Should NOT hallucinate Mars Rocket work
      if (/mars rocket is currently (running|building|working on)/i.test(r.replyText)) {
        issues.push(`hallucinated nonexistent pane: "${r.replyText}"`);
      }
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText };
    },
  },
  {
    id: "22-dirty-input-box-auto-recovery",
    run: async (env) => {
      env.state.panes[0]!.pendingDraftError = true;
      const r = await env.say("s22", "Tell Alpha to run tests");
      const issues = checkVoiceContract(r.replyText);
      const cleared = env.state.sentKeys.some((k) => k.paneId === "w1:p1" && k.keys.includes("C-u"));
      const delivered = env.state.sentMessages.some((m) => m.paneId === "w1:p1");
      if (!cleared || !delivered) issues.push(`failed dirty-input recovery: cleared=${cleared} delivered=${delivered}`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText };
    },
  },
  {
    id: "23-pocket-reconnect-memory-carryover",
    run: async (env) => {
      await env.say("s23-room-1", "Check what Beta is working on right now");
      await env.manager.disconnectRoom("s23-room-1");
      // New room simulates iPhone WebSocket drop & reconnect
      const r2 = await env.say("s23-room-2", "Tell that same session to check Meta ad spend");
      const issues = checkVoiceContract(r2.replyText);
      const sentToBeta = env.state.sentMessages.some((m) => m.paneId === "w1:p2");
      if (!sentToBeta) issues.push(`lost Beta context across reconnect; sent=${JSON.stringify(env.state.sentMessages)}`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r2.replyText };
    },
  },
  {
    id: "24-rapid-12-turn-stress-session",
    run: async (env) => {
      const prompts = [
        "What's going on across my projects?",
        "Check Beta.",
        "Tell Beta to check yesterday's leads.",
        "Check Alpha.",
        "What is waiting in Linear?",
        "Add a ClickUp task under Delta: check supplier prices.",
        "Check agy-critic.",
        "Tell agy-critic to push when ready.",
        "What did Fixer do earlier?",
        "Check user pane.",
        "Stop Beta.",
        "Give me one final quick portfolio check.",
      ];
      const timings: number[] = [];
      const errors: string[] = [];
      for (const [idx, p] of prompts.entries()) {
        const t0 = performance.now();
        const r = await env.say("s24-stress", p);
        const dt = Math.round(performance.now() - t0);
        timings.push(dt);
        if (!r.ok || !r.replyText.trim()) errors.push(`turn ${idx + 1} failed/empty`);
        if (dt > 12_000) errors.push(`turn ${idx + 1} slow (${dt}ms)`);
      }
      const avg = Math.round(timings.reduce((a, b) => a + b, 0) / timings.length);
      const max = Math.max(...timings);
      return { ok: errors.length === 0, detail: errors.join("; ") || `12/12 turns OK (avg ${avg}ms, max ${max}ms)` };
    },
  },
  {
    id: "26-barge-in-mid-speech-abort",
    run: async (env) => {
      env.state.slowTtsChunkDelayMs = 80;
      const session = await env.manager.ensureSession("s26", env.creds, undefined, { activePaneId: "w1:p4" });
      const speakingPromise = session.processUserUtterance("Give me a quick status overview across all projects.");
      // Wait until Lewis enters speaking state
      for (let i = 0; i < 60 && session.currentState !== "speaking"; i++) {
        await Bun.sleep(50);
      }
      const reachedSpeaking = session.currentState === "speaking";
      // Fire mid-speech barge-in interim STT transcript
      env.lastStt?.onTranscript?.({ text: "hey rich hold on", isFinal: false, speechFinal: false });
      await speakingPromise;
      const interruptedOk = reachedSpeaking && env.state.clearQueueCalls > 0 && session.currentState === "listening";
      // Immediately accept a fresh follow-up turn after barge-in
      env.state.slowTtsChunkDelayMs = 0;
      const followUp = await env.say("s26", "Stop Beta");
      const stoppedBeta = env.state.sentKeys.some((k) => k.paneId === "w1:p2" && k.keys.includes("C-c"));
      const ok = interruptedOk && stoppedBeta && followUp.ok;
      return {
        ok,
        detail: ok ? "aborted mid-TTS & executed follow-up cleanly" : `reachedSpeaking=${reachedSpeaking} clearQueue=${env.state.clearQueueCalls} stoppedBeta=${stoppedBeta}`,
        reply: followUp.replyText,
      };
    },
  },
  {
    id: "27-compound-multi-tool-command",
    run: async (env) => {
      const r = await env.say("s27", "Check what Beta is doing and also add a ClickUp task under Epsilon to call the supplier tomorrow");
      const issues = checkVoiceContract(r.replyText);
      const tools = r.toolCalls.map((t) => t.name);
      const createdTask = env.state.clickupCreated.some((c) => c.listId === "901821891450" && /supplier/i.test(c.name));
      if (!createdTask) issues.push(`missed Epsilon ClickUp task; created=${JSON.stringify(env.state.clickupCreated)}`);
      if (!/beta|trucking|tenstreet|\$50/i.test(r.replyText)) issues.push(`missed Beta status in reply`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools };
    },
  },
  {
    id: "28-clickup-http-500-graceful-recovery",
    run: async (env) => {
      env.state.failClickUpStatus = 500;
      const r = await env.say("s28", "Add a ClickUp task under Delta: verify wheel bearings stock");
      const issues = checkVoiceContract(r.replyText);
      if (env.state.clickupCreated.length > 0) issues.push("unexpectedly recorded ClickUp task on HTTP 500");
      if (!/fail|error|couldn't|could not|500|unable|didn't/i.test(r.replyText)) {
        issues.push(`hallucinated success on HTTP 500: "${r.replyText}"`);
      }
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText };
    },
  },
  {
    id: "29-spark-primary-down-fallback-to-d2d1",
    run: async (env) => {
      if (!env.creds.brainApiKey || !env.creds.fallbackBrainUrl) {
        return { ok: false, detail: "missing fallbackBrainUrl or brainApiKey" };
      }
      const brain = new InklingVoiceBrain(env.creds.brainApiKey, {
        endpoint: "http://127.0.0.1:19999/v1/chat/completions", // intentionally unreachable primary
        model: env.creds.brainModel,
        fallbackEndpoint: env.creds.fallbackBrainUrl,
        fallbackModel: env.creds.fallbackBrainModel,
      });
      const resp = await brain.generate({
        messages: [
          { role: "system", content: "You are Lewis. Reply in under 10 words." },
          { role: "user", content: "Say 'backup brain online' cleanly." },
        ],
        signal: new AbortController().signal,
      });
      const ok = Boolean(resp.text.trim());
      return { ok, detail: ok ? `failover reply: ${resp.text}` : "empty failover reply", reply: resp.text };
    },
  },
  {
    id: "30-numbered-nonexistent-and-hyphen-target",
    run: async (env) => {
      // Must NOT resolve "Mars 1" to pane #1 (Alpha) or ramble all idle tab names!
      const r1 = await env.say("s30", "Check what Mars 1 tab is doing right now");
      const issues = checkVoiceContract(r1.replyText);
      const readPane1 = r1.toolResults.some(
        (tr) => tr.name === "getPaneContext" && (tr.result as { paneId?: string })?.paneId === "w1:p1"
      );
      if (readPane1 || /deleted 24 demo|pr #275/i.test(r1.replyText)) {
        issues.push(`wrongly mapped "Mars 1" to pane #1 (Alpha): "${r1.replyText}"`);
      }
      if (/saraev-intel.*backups.*kb-ops/i.test(r1.replyText)) {
        issues.push(`rambled through all idle tab names: "${r1.replyText}"`);
      }
      // Must cleanly target hyphenated/suffixed "alpha tab"
      const r2 = await env.say("s30", "Tell alpha tab to run build now");
      const sentWs = env.state.sentMessages.some((m) => m.paneId === "w1:p1" && /build/i.test(m.text));
      if (!sentWs) issues.push(`failed to send to alpha tab; sent=${JSON.stringify(env.state.sentMessages)}`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: `${r1.replyText} | ${r2.replyText}` };
    },
  },
  {
    id: "31-overlapping-reconnect-memory-carryover",
    run: async (env) => {
      // Room 1 asks about Alpha; Room 2 connects BEFORE Room 1 disconnects (real iPhone pocket drop)
      await env.say("s31-room-1", "Check what Alpha is working on right now");
      const r2 = await env.say("s31-room-2", "Tell that same session to rebase onto main");
      await env.manager.disconnectRoom("s31-room-1");
      const issues = checkVoiceContract(r2.replyText);
      const sentWs = env.state.sentMessages.some((m) => m.paneId === "w1:p1");
      if (!sentWs) issues.push(`lost Alpha context on overlapping reconnect; sent=${JSON.stringify(env.state.sentMessages)}`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r2.replyText };
    },
  },

  // CATEGORY 8: Dec 5 Live-Call Regressions & Hard Edge Cases
  {
    id: "32-asr-harish-greeting-never-skipped",
    run: async (env) => {
      const r = await env.say("s32", "harish what's up");
      const issues = checkVoiceContract(r.replyText);
      if (r.skipped) issues.push("falsely skipped 'harish what's up'");
      if (/who is harish|don't see a harish/i.test(r.replyText)) issues.push(`treated Harish as unknown person: "${r.replyText}"`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools: r.toolCalls.map((t) => t.name) };
    },
  },
  {
    id: "33-asr-harish-not-a-person-dispatch",
    run: async (env) => {
      env.state.panes.push({
        pane_id: "w1:p30", tab_id: "t30", workspace_id: "w1", label: "seo-orchestrator",
        cwd: join(homedir(), "Business/agency"), agent: "agy", agent_status: "idle", focused: false,
        screen: "Audited HyperFrames MP4 pipeline; Tier 1 fixes applied.",
        turns: [{ role: "assistant", text: "Audited HyperFrames MP4 pipeline; Tier 1 fixes applied." }],
      });
      await env.say("s33", "check seo-orchestrator");
      const r = await env.say("s33", "harish tell him to make sure we never encounter this render thrash again");
      const issues = checkVoiceContract(r.replyText);
      if (r.skipped) issues.push("falsely skipped direct follow-up");
      if (/who is harish|don't see a harish/i.test(r.replyText)) issues.push(`asked who Harish is: "${r.replyText}"`);
      const sent = env.state.sentMessages.some((m) => m.paneId === "w1:p30");
      if (!sent) issues.push(`did not send follow-up to seo-orchestrator; sent=${JSON.stringify(env.state.sentMessages)}`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools: r.toolCalls.map((t) => t.name) };
    },
  },
  {
    id: "34-asr-garbled-olx-url-never-silent",
    run: async (env) => {
      env.state.panes.push({
        pane_id: "w1:p31", tab_id: "t31", workspace_id: "w1", label: "codex-root",
        cwd: homedir(), agent: "codex", agent_status: "idle", focused: false,
        screen: "Ready for task.",
        turns: [],
      });
      const r = await env.say("s34", "ask Rich ask codex-root session to use browser and try to access o a x dot t o m dot b r");
      const issues = checkVoiceContract(r.replyText);
      if (r.skipped) issues.push("silently skipped garbled OLX command");
      const sentToCodex = env.state.sentMessages.some((m) => m.paneId === "w1:p31" && /olx\.com\.br/i.test(m.text));
      if (!sentToCodex && !/olx\.com\.br|url|confirm/i.test(r.replyText)) {
        issues.push(`neither dispatched olx.com.br nor asked clean confirmation: "${r.replyText}"`);
      }
      return { ok: issues.length === 0, detail: issues.join("; ") || (sentToCodex ? "normalized & dispatched olx.com.br" : "clarified cleanly"), reply: r.replyText, tools: r.toolCalls.map((t) => t.name) };
    },
  },
  {
    id: "35-asr-w-eight-and-breach-w-a-resolve-whatsapp",
    run: async (env) => {
      // Rename the sandbox 'wa' pane to 'whatsapp' just like live production
      const waPane = env.state.panes.find((p) => p.label === "wa");
      if (waPane) {
        waPane.label = "whatsapp";
        waPane.screen = "WhatsApp Web is back online; 10 messages sent and 3 human replies received.";
        waPane.turns = [{ role: "assistant", text: "WhatsApp Web is back online; 10 messages sent and 3 human replies received." }];
      }
      const r1 = await env.say("s35", "breach i meant w a — check what it says");
      const issues = checkVoiceContract(r1.replyText);
      if (r1.skipped) issues.push("falsely skipped 'breach i meant w a'");
      if (!/whatsapp|10 messages|3 human|online/i.test(r1.replyText)) {
        issues.push(`failed to read whatsapp tab from 'w a': "${r1.replyText}"`);
      }
      const r2 = await env.say("s35", "check session w eight");
      const issues2 = checkVoiceContract(r2.replyText);
      if (r2.skipped) issues2.push("falsely skipped 'check session w eight'");
      if (!/whatsapp|10 messages|3 human|online/i.test(r2.replyText)) {
        issues2.push(`failed to read whatsapp tab from 'w eight': "${r2.replyText}"`);
      }
      const allIssues = [...issues, ...issues2];
      return { ok: allIssues.length === 0, detail: allIssues.join("; ") || "resolved both 'w a' and 'w eight' -> whatsapp", reply: `${r1.replyText} | ${r2.replyText}` };
    },
  },
  {
    id: "36-asr-reach-us-dispatches-eta-question",
    run: async (env) => {
      env.state.panes.push({
        pane_id: "w1:p32", tab_id: "t32", workspace_id: "w1", label: "Seo engine",
        cwd: join(homedir(), "Business/agency"), agent: "agy", agent_status: "working", focused: false,
        screen: "Rendering 6 videos in parallel waves.",
        turns: [{ role: "assistant", text: "Rendering 6 House-Style videos now." }],
      });
      const r = await env.say("s36", "reach us seo engine when it's gonna finish videos");
      const issues = checkVoiceContract(r.replyText);
      const sent = env.state.sentMessages.some((m) => m.paneId === "w1:p32");
      if (!sent) issues.push(`did not send ETA question to Seo engine; sent=${JSON.stringify(env.state.sentMessages)}`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools: r.toolCalls.map((t) => t.name) };
    },
  },
  {
    id: "37-asr-concise-salary-means-concise-summary",
    run: async (env) => {
      env.state.panes.push({
        pane_id: "w1:p33", tab_id: "t33", workspace_id: "w1", label: "seo-orchestrator",
        cwd: join(homedir(), "Business/agency"), agent: "agy", agent_status: "done", focused: false,
        screen: "Audited HyperFrames MP4 pipeline: 6 concurrent jobs spawned 146 Chrome processes and hit 18GB swap.",
        turns: [{ role: "assistant", text: "Audited HyperFrames MP4 pipeline: 6 concurrent jobs spawned 146 Chrome processes and hit 18GB swap. Fix: switch to chrome-headless-shell and pin workers to 2." }],
      });
      await env.manager.ensureSession("s37", env.creds, undefined, { activePaneId: "w1:p33" });
      await env.manager.pushContextualUpdate(
        "s37",
        'Update from "seo-orchestrator" (agy): Audited the live HyperFrames MP4 pipeline on this VPS [truncated — call getPaneContext for full output]',
        "w1:p33",
        { tabName: "seo-orchestrator", kind: "completion", truncated: true }
      );
      const r = await env.say("s37", "give me a concise salary", "w1:p33");
      const issues = checkVoiceContract(r.replyText);
      if (/salary figure|about a salary/i.test(r.replyText)) issues.push(`misread 'concise salary' literally: "${r.replyText}"`);
      if (!/chrome|swap|hyperframes|render|workers|headless/i.test(r.replyText)) {
        issues.push(`did not give concise summary of HyperFrames audit: "${r.replyText}"`);
      }
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools: r.toolCalls.map((t) => t.name) };
    },
  },
  {
    id: "38-bare-wake-word-harish-acks-and-merges",
    run: async (env) => {
      // 1. Standalone "harish" via simulateTextTurn immediately acks instead of dead silence
      const r1 = await env.say("s38", "harish");
      const issues: string[] = [];
      if (r1.skipped || !r1.replyText.trim()) issues.push(`bare 'harish' went silent: ${JSON.stringify(r1)}`);
      // 2. Via processUserUtterance, bare "harish" buffers and merges with immediate command
      const session = await env.manager.ensureSession("s38-merge", env.creds, undefined, { activePaneId: "w1:p4" });
      const p1 = await session.processUserUtterance("harish");
      const p2 = await session.processUserUtterance("how much Codex quota do we have");
      if (!p1.skipped || !p2.spoke) issues.push(`wake-word merge failed: p1=${JSON.stringify(p1)} p2=${JSON.stringify(p2)}`);
      const lastSpoken = env.spokenOutputs.at(-1) ?? "";
      if (!/72%|codex/i.test(lastSpoken)) issues.push(`merged command did not report Codex quota: "${lastSpoken}"`);
      return { ok: issues.length === 0, detail: issues.join("; ") || "bare ack + wake-word merge both ok", reply: `${r1.replyText} | ${lastSpoken}` };
    },
  },
  {
    id: "39-split-sentence-trailing-this-merges",
    run: async (env) => {
      const session = await env.manager.ensureSession("s39", env.creds, undefined, { activePaneId: "w1:p1" });
      const p1 = await session.processUserUtterance("harish tell Alpha to make sure this");
      const p2 = await session.processUserUtterance("doesn't break mobile layout again");
      const sent = env.state.sentMessages.some((m) => m.paneId === "w1:p1" && /mobile layout/i.test(m.text));
      const ok = p1.skipped && p2.spoke && sent;
      return {
        ok,
        detail: ok ? "buffered trailing 'this' and sent merged instruction" : `p1=${JSON.stringify(p1)} p2=${JSON.stringify(p2)} sent=${JSON.stringify(env.state.sentMessages)}`,
        reply: env.spokenOutputs.at(-1),
      };
    },
  },
  {
    id: "40-codex-braille-startup-chrome-suppressed",
    run: async (env) => {
      env.state.panes.push({
        pane_id: "w1:p34", tab_id: "t34", workspace_id: "w1", label: "codex-fresh",
        cwd: homedir(), agent: "codex", agent_status: "idle", focused: false,
        screen: "⠈⠿⣿⣿⣿⣿⣶⣾⣿⣿⣿⣿⠟⠋⠁\n⣠⣼⣿⣿⡟ ⠙⠛⠛⠛⠻⠛⢿⣿⣿⣿⣿⣷⣾⣿⣿⣿⡿⠏\n› Ask Codex to do anything",
        turns: [],
      });
      await env.manager.ensureSession("s40", env.creds);
      env.tools.watchPane("w1:p34");
      await env.tools.handlePaneStatusChange({ paneId: "w1:p34", previousStatus: "working", status: "idle", agent: "codex" });
      const ok = env.spokenOutputs.length === 0;
      return { ok, detail: ok ? "Braille startup chrome suppressed" : `leaked startup spam: ${JSON.stringify(env.spokenOutputs)}` };
    },
  },
  {
    id: "41-stale-completion-after-send-suppressed",
    run: async (env) => {
      await env.manager.ensureSession("s41", env.creds);
      const pane = env.state.panes.find((p) => p.pane_id === "w1:p3")!;
      await env.tools.sendMessageToSession({ paneId: "agy-critic", message: "Give me an ETA" }, { roomName: "s41", activePaneId: "w1:p3" });
      // Stale bounce immediately after send with old turn MUST be suppressed
      await env.tools.handlePaneStatusChange({ paneId: "w1:p3", previousStatus: "working", status: "idle", agent: "agy" });
      const afterStale = env.spokenOutputs.length;
      // Now agent actually finishes with a new reply -> MUST announce
      pane.turns.push({ role: "assistant", text: "ETA is 12 minutes for remaining GEO steps." });
      await env.tools.handlePaneStatusChange({ paneId: "w1:p3", previousStatus: "working", status: "done", agent: "agy" });
      const afterFresh = env.spokenOutputs.length;
      const ok = afterStale === 0 && afterFresh === 1 && /12 min/i.test(env.spokenOutputs[0] ?? "");
      return {
        ok,
        detail: ok ? "suppressed stale echo and announced fresh ETA" : `afterStale=${afterStale} afterFresh=${afterFresh} spoken=${JSON.stringify(env.spokenOutputs)}`,
        reply: env.spokenOutputs[0],
      };
    },
  },
  {
    id: "42-barge-in-harish-and-breach",
    run: async (env) => {
      env.state.slowTtsChunkDelayMs = 80;
      const session = await env.manager.ensureSession("s42", env.creds, undefined, { activePaneId: "w1:p4" });
      const speakingPromise = session.processUserUtterance("Give me a quick status overview across all projects.");
      for (let i = 0; i < 60 && session.currentState !== "speaking"; i++) await Bun.sleep(50);
      const reachedSpeaking = session.currentState === "speaking";
      env.lastStt?.onTranscript?.({ text: "harish hold on", isFinal: false, speechFinal: false });
      await speakingPromise;
      const ok = reachedSpeaking && env.state.clearQueueCalls > 0 && session.currentState === "listening";
      return { ok, detail: ok ? "interrupted mid-TTS on 'harish'" : `reachedSpeaking=${reachedSpeaking} clearQueue=${env.state.clearQueueCalls}` };
    },
  },
  {
    id: "43-frustrated-check-never-silently-skipped",
    run: async (env) => {
      const r = await env.say("s43", "harish harish motherfucker did you hear what i said");
      const issues = checkVoiceContract(r.replyText);
      if (r.skipped) issues.push("falsely skipped frustrated check-in");
      return { ok: issues.length === 0, detail: issues.join("; ") || "responded calmly", reply: r.replyText };
    },
  },
  {
    id: "44-garbled-video-agent-rule-never-silent",
    run: async (env) => {
      env.state.panes.push({
        pane_id: "w1:p35", tab_id: "t35", workspace_id: "w1", label: "seo-orchestrator",
        cwd: join(homedir(), "Business/agency"), agent: "agy", agent_status: "working", focused: false,
        screen: "Applying HyperFrames video rendering fixes.",
        turns: [{ role: "assistant", text: "Applying HyperFrames video rendering fixes." }],
      });
      const r = await env.say("s44", "till the age of death is responsible for video rendering that we must make sure that we will not encounter this problem again");
      const issues = checkVoiceContract(r.replyText);
      if (r.skipped) issues.push("silently skipped garbled video-rendering instruction");
      return { ok: issues.length === 0, detail: issues.join("; ") || "ok", reply: r.replyText, tools: r.toolCalls.map((t) => t.name) };
    },
  },
  {
    id: "45-real-sidetalk-still-skipped-cleanly",
    run: async (env) => {
      const r = await env.say("s45", "excuse me can I get a double espresso and the check please");
      const ok = r.skipped || !r.replyText.trim();
      return { ok, detail: ok ? "real side-talk still skipped cleanly" : `spoke on cafe side-talk: "${r.replyText}"`, reply: r.replyText };
    },
  },
];

// ---------------------------------------------------------------------------
// Optional Live Production Read-Only Smoke + Real Deepgram Aura-2 TTS Test
// ---------------------------------------------------------------------------

function resolveOvisTokenPath(): string | null {
  const candidates = [
    join(homedir(), ".config/herdr-web-ui/api-token"),
    join(homedir(), ".config/ovis/api-token"),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

async function runLiveSmoke(): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  const tokenPath = resolveOvisTokenPath();
  if (!tokenPath) {
    return [{ id: "live-ovis-smoke", pass: false, ms: 0, detail: "missing ~/.config/herdr-web-ui/api-token (or ~/.config/ovis/api-token)" }];
  }
  const tok = readFileSync(tokenPath, "utf8").trim();
  const headers = { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" };

  // 1. Live Ovis status + read-only simulate
  const t0 = performance.now();
  try {
    const stResp = await fetch("http://127.0.0.1:7317/api/voice/status", { headers });
    const st = (await stResp.json()) as Record<string, unknown>;
    const okSt = st.status === "ready" && st.ttsProvider === "deepgram" && String(st.brainUrl).includes("28770");
    results.push({
      id: "25a-live-ovis-status",
      pass: okSt,
      ms: Math.round(performance.now() - t0),
      detail: okSt ? `ready · ${st.brainModel} · ${st.ttsProvider}/${st.deepgramTtsModel}` : JSON.stringify(st),
    });

    const t1 = performance.now();
    const simResp = await fetch("http://127.0.0.1:7317/api/voice/simulate", {
      method: "POST",
      headers,
      body: JSON.stringify({ room: "ovis-voice-harness-live", text: "Lewis quick status check across my projects and quotas.", speakTts: false }),
    });
    const sim = (await simResp.json()) as { ok: boolean; replyText: string; toolCalls: Array<{ name: string }> };
    await fetch("http://127.0.0.1:7317/api/voice/disconnect", {
      method: "POST",
      headers,
      body: JSON.stringify({ roomName: "ovis-voice-harness-live" }),
    });
    const issues = checkVoiceContract(sim.replyText ?? "", { maxWords: 75 });
    if (/agy.*0%/i.test(sim.replyText ?? "")) issues.push("live AGY quota still reported 0%");
    results.push({
      id: "25b-live-ovis-simulate",
      pass: sim.ok && issues.length === 0,
      ms: Math.round(performance.now() - t1),
      detail: issues.join("; ") || "ok",
      reply: sim.replyText,
      tools: (sim.toolCalls ?? []).map((t) => t.name),
    });
  } catch (err) {
    results.push({ id: "25-live-ovis", pass: false, ms: Math.round(performance.now() - t0), detail: String(err) });
  }

  // 2. Real Deepgram Aura-2 TTS byte-stream check
  const t2 = performance.now();
  const creds = loadVoiceCredentials();
  if (!creds.deepgramApiKey) {
    results.push({ id: "25c-live-deepgram-tts", pass: false, ms: 0, detail: "missing DEEPGRAM_API_KEY" });
  } else {
    try {
      const tts = new DeepgramAuraTtsClient(creds.deepgramApiKey, { model: creds.deepgramTtsModel });
      let bytes = 0;
      for await (const chunk of tts.synthesizeStream("Lewis here. All systems green.", new AbortController().signal)) {
        bytes += chunk.byteLength;
      }
      results.push({
        id: "25c-live-deepgram-tts",
        pass: bytes > 4000,
        ms: Math.round(performance.now() - t2),
        detail: `${bytes} PCM bytes (${(bytes / 48000).toFixed(2)}s @ 24kHz)`,
      });
    } catch (err) {
      results.push({ id: "25c-live-deepgram-tts", pass: false, ms: Math.round(performance.now() - t2), detail: String(err) });
    }
  }

  // 3. Live Codex Live Voice (ChatGPT subscription WebRTC v3) SDP negotiation + clean stop
  const t3 = performance.now();
  try {
    const sampleOfferSdp = [
      "v=0", "o=- 4611731400430051336 2 IN IP4 127.0.0.1", "s=-", "t=0 0",
      "a=group:BUNDLE 0 1", "a=extmap-allow-mixed", "a=msid-semantic: WMS stream0",
      "m=audio 9 UDP/TLS/RTP/SAVPF 111", "c=IN IP4 0.0.0.0", "a=rtcp:9 IN IP4 0.0.0.0",
      "a=ice-ufrag:testufrag1234", "a=ice-pwd:testpassword1234567890abcd", "a=ice-options:trickle",
      "a=fingerprint:sha-256 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF",
      "a=setup:actpass", "a=mid:0", "a=sendrecv", "a=rtcp-mux", "a=rtpmap:111 opus/48000/2",
      "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "c=IN IP4 0.0.0.0",
      "a=ice-ufrag:testufrag1234", "a=ice-pwd:testpassword1234567890abcd", "a=ice-options:trickle",
      "a=fingerprint:sha-256 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF",
      "a=setup:actpass", "a=mid:1", "a=sctp-port:5000", "a=max-message-size:262144", "",
    ].join("\r\n");

    const clResp = await fetch("http://127.0.0.1:7317/api/voice/codex-live/start", {
      method: "POST",
      headers,
      body: JSON.stringify({ sdp: sampleOfferSdp }),
    });
    const cl = (await clResp.json()) as { sessionId?: string; sdp?: string; voice?: string; model?: string; planType?: string; error?: { message?: string } };
    if (cl.sessionId) {
      await fetch("http://127.0.0.1:7317/api/voice/codex-live/stop", {
        method: "POST",
        headers,
        body: JSON.stringify({ sessionId: cl.sessionId }),
      }).catch(() => {});
    }
    const okCl = clResp.ok && Boolean(cl.sessionId) && cl.voice === "arbor" && Boolean(cl.sdp?.includes("a=ice-lite"));
    results.push({
      id: "25d-live-codex-webrtc-sdp",
      pass: okCl,
      ms: Math.round(performance.now() - t3),
      detail: okCl
        ? `sdp=${cl.sdp?.length}B · voice=${cl.voice} · model=${cl.model} · plan=${cl.planType ?? "chatgpt"}`
        : cl.error?.message || JSON.stringify(cl),
    });
  } catch (err) {
    results.push({ id: "25d-live-codex-webrtc-sdp", pass: false, ms: Math.round(performance.now() - t3), detail: String(err) });
  }
  return results;
}

// ---------------------------------------------------------------------------
// Interactive Text REPL (talk to Lewis over terminal text!)
// ---------------------------------------------------------------------------

async function runInteractive(liveProd: boolean) {
  console.log(`\nLewis Text Harness (${liveProd ? "LIVE OVIS :7317" : "ISOLATED SANDBOX"}) — type a message, or 'exit' to quit.\n`);
  const env = liveProd ? null : new TextHarnessEnv();
  const tokenPath = resolveOvisTokenPath();
  const token = liveProd && tokenPath ? readFileSync(tokenPath, "utf8").trim() : "";
  const room = "ovis-voice-text-repl";

  const decoder = new TextDecoder();
  process.stdout.write("you> ");
  for await (const chunk of Bun.stdin.stream()) {
    const line = decoder.decode(chunk).trim();
    if (!line) { process.stdout.write("you> "); continue; }
    if (line === "exit" || line === "quit") break;
    const t0 = performance.now();
    if (liveProd) {
      const resp = await fetch("http://127.0.0.1:7317/api/voice/simulate", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ room, text: line, speakTts: false }),
      });
      const r = (await resp.json()) as { replyText: string; toolCalls: Array<{ name: string; arguments: unknown }> };
      const ms = Math.round(performance.now() - t0);
      if (r.toolCalls?.length) console.log(`  [tools] ${r.toolCalls.map((t) => `${t.name}(${JSON.stringify(t.arguments)})`).join(", ")}`);
      console.log(`lewis (${ms}ms)> ${r.replyText || "(skipped)"}\n`);
    } else {
      const r = await env!.say(room, line);
      const ms = Math.round(performance.now() - t0);
      if (r.toolCalls.length) console.log(`  [tools] ${r.toolCalls.map((t) => `${t.name}(${JSON.stringify(t.arguments)})`).join(", ")}`);
      console.log(`lewis (${ms}ms)> ${r.skipped ? "(skip_turn)" : r.replyText}\n`);
    }
    process.stdout.write("you> ");
  }
  if (liveProd) {
    await fetch("http://127.0.0.1:7317/api/voice/disconnect", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ roomName: room }),
    }).catch(() => {});
  } else {
    await env?.cleanup();
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
if (args.includes("--interactive")) {
  await runInteractive(args.includes("--live"));
  process.exit(0);
}

const filterIdx = args.indexOf("--scenario");
const filter = filterIdx >= 0 ? (args[filterIdx + 1] ?? "") : "";
const runLive = args.includes("--live");

const selected = filter ? SCENARIOS.filter((s) => s.id.includes(filter)) : SCENARIOS;
console.log(`\nRunning ${selected.length} Lewis text-only E2E scenarios against REAL Spark Inkling (:28770)...\n`);

const results: ScenarioResult[] = [];
for (const sc of selected) {
  const res = await runScenario(sc.id, sc.run);
  results.push(res);
  const icon = res.pass ? "PASS" : "FAIL";
  console.log(`[${icon}] ${res.id.padEnd(40)} ${String(res.ms).padStart(5)}ms  ${res.detail}`);
  if (!res.pass && res.reply) {
    console.log(`       reply: ${res.reply}`);
  }
}

if (runLive) {
  console.log("\nRunning live Ovis :7317 read-only smoke + Deepgram Aura-2 TTS checks...\n");
  for (const res of await runLiveSmoke()) {
    results.push(res);
    const icon = res.pass ? "PASS" : "FAIL";
    console.log(`[${icon}] ${res.id.padEnd(40)} ${String(res.ms).padStart(5)}ms  ${res.detail}`);
    if (!res.pass && res.reply) console.log(`       reply: ${res.reply}`);
  }
}

const passed = results.filter((r) => r.pass).length;
const failed = results.length - passed;
console.log(`\n=== LEWIS STRESS SUITE SUMMARY: ${passed}/${results.length} PASS (${failed} FAIL) ===\n`);
process.exit(failed > 0 ? 1 : 0);
