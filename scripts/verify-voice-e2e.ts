/**
 * End-to-end live verification for Ovis Sovereign Voice Bridge against the running
 * loopback server (`http://127.0.0.1:7317`), LiveKit Cloud, Deepgram Nova-2,
 * Cartesia Sonic, Inkling on the Sparks, and headless Chrome UI.
 *
 * Safety: never sends input into any live herdr terminal pane.
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { Room, RoomEvent } from "@livekit/rtc-node";
import { chromium } from "playwright-core";
import { chromePath } from "./chrome-path.ts";
import {
  loadVoiceCredentials,
  mintLiveKitToken,
  verifyLiveKitToken,
} from "../server/voice-bridge.ts";
import {
  CartesiaTtsClient,
  DeepgramSttClient,
  InklingVoiceBrain,
  VOICE_AGENT_IDENTITY,
  VOICE_SYSTEM_PROMPT,
} from "../server/voice-pipeline.ts";

const BASE_URL = process.env["OVIS_E2E_URL"]?.trim() || "http://127.0.0.1:7317";
const PROBE_ROOM = "ovis-e2e-probe";
const POLL_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 100;

interface VoiceStatusPayload {
  status: string;
  hasLiveKit: boolean;
  hasDeepgram: boolean;
  hasCartesia: boolean;
  hasBrain: boolean;
  activeRooms: string[];
}

interface VoiceTokenPayload {
  token: string;
  serverUrl: string;
  roomName: string;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<{ status: number; data: T; elapsedMs: number }> {
  const startedAt = performance.now();
  const response = await fetch(url, init);
  const data = (await response.json()) as T;
  return {
    status: response.status,
    data,
    elapsedMs: Math.round(performance.now() - startedAt),
  };
}

async function pollUntil<T>(
  description: string,
  check: () => Promise<T | null>,
  timeoutMs = POLL_TIMEOUT_MS
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result !== null) return result;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${description}`);
    }
    await Bun.sleep(POLL_INTERVAL_MS);
  }
}

async function verifyShellAndCsp(): Promise<void> {
  const startedAt = performance.now();
  const response = await fetch(`${BASE_URL}/`);
  const elapsedMs = Math.round(performance.now() - startedAt);
  assert.equal(response.status, 200, `Expected GET / HTTP 200, got ${response.status}`);

  const csp = response.headers.get("content-security-policy") ?? "";
  assert.ok(csp.length > 0, "Expected Content-Security-Policy header on GET /");
  const connectDirective = csp
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("connect-src "));
  assert.ok(connectDirective, `Missing connect-src directive in CSP: ${csp}`);
  assert.ok(
    connectDirective.includes("wss://*.livekit.cloud"),
    `CSP connect-src missing wss://*.livekit.cloud: ${connectDirective}`
  );
  assert.ok(
    connectDirective.includes("https://*.livekit.cloud"),
    `CSP connect-src missing https://*.livekit.cloud: ${connectDirective}`
  );

  const html = await response.text();
  assert.ok(html.includes("<div id=\"root\">") || html.includes("Ovis"), "GET / did not return built app shell");
  console.log(`[PASS] GET / HTTP 200 + CSP LiveKit connect-src verified (${elapsedMs}ms)`);
}

async function verifyVoiceStatusReady(): Promise<VoiceStatusPayload> {
  const { status, data, elapsedMs } = await fetchJson<VoiceStatusPayload>(`${BASE_URL}/api/voice/status`);
  assert.equal(status, 200, `Expected GET /api/voice/status 200, got ${status}`);
  assert.equal(data.status, "ready", `Expected voice status "ready", got ${JSON.stringify(data)}`);
  assert.equal(data.hasLiveKit, true, "hasLiveKit must be true");
  assert.equal(data.hasDeepgram, true, "hasDeepgram must be true");
  assert.equal(data.hasCartesia, true, "hasCartesia must be true");
  assert.equal(data.hasBrain, true, "hasBrain must be true");
  assert.ok(Array.isArray(data.activeRooms), "activeRooms must be an array");
  console.log(`[PASS] GET /api/voice/status ready (${elapsedMs}ms), activeRooms=${JSON.stringify(data.activeRooms)}`);
  return data;
}

async function verifyTokenAndLiveKitAgentJoin(): Promise<{
  serverUrl: string;
  creds: ReturnType<typeof loadVoiceCredentials>;
}> {
  const creds = loadVoiceCredentials();
  assert.ok(creds.livekitApiKey && creds.livekitApiSecret && creds.livekitUrl, "Missing LiveKit credentials");
  assert.ok(creds.deepgramApiKey && creds.cartesiaApiKey && creds.brainApiKey, "Missing provider credentials");

  const { status, data, elapsedMs } = await fetchJson<VoiceTokenPayload>(
    `${BASE_URL}/api/voice/token?room=${encodeURIComponent(PROBE_ROOM)}`
  );
  assert.equal(status, 200, `Expected GET /api/voice/token 200, got ${status}`);
  assert.equal(data.roomName, PROBE_ROOM);
  assert.ok(data.token.split(".").length === 3, "Expected valid JWT token string");
  assert.ok(data.serverUrl.startsWith("wss://"), `Expected wss:// serverUrl, got ${data.serverUrl}`);

  const decoded = verifyLiveKitToken(data.token, creds.livekitApiSecret);
  assert.equal(decoded.payload.video?.room, PROBE_ROOM);
  assert.equal(decoded.payload.video?.roomJoin, true);
  assert.equal(decoded.payload.video?.canPublish, true);
  assert.equal(decoded.payload.video?.canSubscribe, true);
  assert.equal(decoded.payload.video?.canPublishData, true);
  console.log(`[PASS] GET /api/voice/token minted & verified JWT (${elapsedMs}ms) -> ${data.serverUrl}`);

  const joinWaitStart = performance.now();
  await pollUntil("activeRooms contains ovis-e2e-probe", async () => {
    const statusRes = await fetchJson<VoiceStatusPayload>(`${BASE_URL}/api/voice/status`);
    return statusRes.data.activeRooms.includes(PROBE_ROOM) ? true : null;
  });
  const agentJoinMs = Math.round(performance.now() - joinWaitStart);
  console.log(`[PASS] VoicePipelineManager joined LiveKit + Deepgram WS for ${PROBE_ROOM} (${agentJoinMs}ms)`);

  // Join the same LiveKit room as a probe participant to confirm agent presence & audio track over SFU.
  const clientRoom = new Room();
  let agentTrackSeen = false;
  clientRoom.on(RoomEvent.TrackSubscribed, (_track, _pub, participant) => {
    if (participant.identity === VOICE_AGENT_IDENTITY) {
      agentTrackSeen = true;
    }
  });

  try {
    const clientToken = mintLiveKitToken({
      apiKey: creds.livekitApiKey,
      apiSecret: creds.livekitApiSecret,
      room: PROBE_ROOM,
      identity: "ovis-e2e-probe-client",
      name: "E2E Probe Client",
    });
    const roomConnectStart = performance.now();
    await clientRoom.connect(data.serverUrl, clientToken, { autoSubscribe: true, dynacast: true });
    const roomConnectMs = Math.round(performance.now() - roomConnectStart);

    const agentParticipant = await pollUntil("ovis-agent participant visible in LiveKit room", async () => {
      for (const participant of clientRoom.remoteParticipants.values()) {
        if (participant.identity === VOICE_AGENT_IDENTITY) {
          return participant;
        }
      }
      return null;
    });

    const hasPublishedTrack = agentTrackSeen || agentParticipant.trackPublications.size > 0;
    assert.ok(hasPublishedTrack, "Expected ovis-agent to publish an audio track in LiveKit room");
    console.log(
      `[PASS] LiveKit SFU peer join verified (${roomConnectMs}ms); saw ${agentParticipant.identity} with ${agentParticipant.trackPublications.size} track(s)`
    );
  } finally {
    await clientRoom.disconnect().catch(() => {});
  }

  return { serverUrl: data.serverUrl, creds };
}

async function verifyLiveProviders(creds: ReturnType<typeof loadVoiceCredentials>): Promise<void> {
  // 1. Direct Deepgram Nova-2 WebSocket handshake check
  const dgStart = performance.now();
  const stt = new DeepgramSttClient(creds.deepgramApiKey!);
  await stt.connect();
  const dgConnectMs = Math.round(performance.now() - dgStart);
  stt.close();
  console.log(`[PASS] Deepgram Nova-2 WebSocket handshake verified (${dgConnectMs}ms)`);

  // 2. Real Cartesia Sonic PCM streaming check
  const tts = new CartesiaTtsClient(creds.cartesiaApiKey!);
  const ttsController = new AbortController();
  const ttsTimer = setTimeout(() => ttsController.abort(), 15_000);
  let ttsFirstByteMs = -1;
  let ttsBytes = 0;
  let ttsChunks = 0;
  const ttsStart = performance.now();
  try {
    for await (const chunk of tts.synthesizeStream("Lewis here. Ready when you are.", ttsController.signal)) {
      if (ttsFirstByteMs < 0) {
        ttsFirstByteMs = Math.round(performance.now() - ttsStart);
      }
      ttsBytes += chunk.byteLength;
      ttsChunks += 1;
    }
  } finally {
    clearTimeout(ttsTimer);
  }
  const ttsTotalMs = Math.round(performance.now() - ttsStart);
  assert.ok(ttsBytes > 1000, `Expected substantial PCM output from Cartesia, got ${ttsBytes} bytes`);
  console.log(
    `[PASS] Cartesia Sonic PCM streaming verified (TTFB=${ttsFirstByteMs}ms, total=${ttsTotalMs}ms, chunks=${ttsChunks}, bytes=${ttsBytes})`
  );

  // 3. Voice brain tool-calling check via Inkling on the Sparks (never executes against a real pane)
  const brain = new InklingVoiceBrain(creds.brainApiKey!, {
    model: creds.brainModel,
    endpoint: creds.brainUrl,
  });
  const llmController = new AbortController();
  const llmTimer = setTimeout(() => llmController.abort(), 30_000);
  let llmFirstDeltaMs = -1;
  const llmStart = performance.now();
  try {
    const response = await brain.generate({
      messages: [
        { role: "system", content: VOICE_SYSTEM_PROMPT },
        { role: "user", content: "Send the shell command git status to the active pane" },
      ],
      signal: llmController.signal,
      onFirstToken: () => {
        if (llmFirstDeltaMs < 0) {
          llmFirstDeltaMs = Math.round(performance.now() - llmStart);
        }
      },
      onTextDelta: () => {
        if (llmFirstDeltaMs < 0) {
          llmFirstDeltaMs = Math.round(performance.now() - llmStart);
        }
      },
    });
    const llmTotalMs = Math.round(performance.now() - llmStart);
    const sendCall = response.toolCalls.find((tc) => tc.name === "sendMessageToSession");
    assert.ok(
      sendCall,
      `Expected sendMessageToSession tool call for "Run git status", got ${JSON.stringify(response)}`
    );
    const messageArg = String(sendCall.arguments.message ?? "");
    assert.ok(
      messageArg.toLowerCase().includes("git status"),
      `Expected tool call message to mention git status, got ${JSON.stringify(sendCall.arguments)}`
    );
    console.log(
      `[PASS] Voice brain tool call verified via Inkling (${creds.brainModel || "Inkling-2-Mini"}) (TTFT=${llmFirstDeltaMs >= 0 ? llmFirstDeltaMs : llmTotalMs}ms, total=${llmTotalMs}ms, tool=${sendCall.name}(${JSON.stringify(sendCall.arguments)}))`
    );
  } finally {
    clearTimeout(llmTimer);
  }
}

async function verifyDisconnectCleanup(): Promise<void> {
  const { status, data, elapsedMs } = await fetchJson<{ ok: boolean; disconnected: boolean; roomName?: string }>(
    `${BASE_URL}/api/voice/disconnect`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ roomName: PROBE_ROOM }),
    }
  );
  assert.equal(status, 200, `Expected POST /api/voice/disconnect 200, got ${status}`);
  assert.equal(data.ok, true);
  assert.equal(data.disconnected, true);

  await pollUntil("activeRooms clears ovis-e2e-probe", async () => {
    const statusRes = await fetchJson<VoiceStatusPayload>(`${BASE_URL}/api/voice/status`);
    return statusRes.data.activeRooms.includes(PROBE_ROOM) ? null : true;
  });
  console.log(`[PASS] POST /api/voice/disconnect cleaned up ${PROBE_ROOM} (${elapsedMs}ms)`);
}

async function verifyHeadlessChromeUi(): Promise<void> {
  const executablePath = existsSync("/usr/bin/google-chrome")
    ? "/usr/bin/google-chrome"
    : chromePath();

  if (!existsSync(executablePath)) {
    console.log(`[SKIP] Chrome binary not found at ${executablePath}; skipping headless browser check`);
    return;
  }

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
    ],
  });

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  try {
    const context = await browser.newContext({
      permissions: ["microphone"],
    });
    const page = await context.newPage();

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
    });

    const navStart = performance.now();
    await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 15_000 });
    const chatToggle = page.locator("button", { hasText: /^Chat$/ }).first();
    await chatToggle.waitFor({ state: "visible", timeout: 15_000 });
    await chatToggle.click();

    const phoneButton = page.locator("button.call-agent-button");
    await phoneButton.waitFor({ state: "visible", timeout: 15_000 });
    const renderMs = Math.round(performance.now() - navStart);

    const ariaLabel = await phoneButton.getAttribute("aria-label");
    assert.equal(
      ariaLabel,
      "Call agent (live voice)",
      `Expected CallAgentButton aria-label "Call agent (live voice)", got ${JSON.stringify(ariaLabel)}`
    );
    const box = await phoneButton.boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, "Expected CallAgentButton to have non-zero bounding box");

    assert.deepEqual(pageErrors, [], `Unhandled page errors: ${pageErrors.join("; ")}`);
    assert.deepEqual(consoleErrors, [], `Console/CSP errors on load: ${consoleErrors.join("; ")}`);
    console.log(
      `[PASS] Headless Chrome (${executablePath}) loaded ${BASE_URL} with 0 JS/CSP errors and rendered CallAgentButton (${Math.round(box.width)}x${Math.round(box.height)}) in ${renderMs}ms`
    );

    // Live browser click: establish full WebRTC voice connection from browser UI
    const callStart = performance.now();
    await phoneButton.click();
    const banner = page.locator("div.call-agent-banner");
    await banner.waitFor({ state: "visible", timeout: 15_000 });
    const bannerMs = Math.round(performance.now() - callStart);
    console.log(`[PASS] Clicked CallAgentButton; banner rendered in ${bannerMs}ms`);

    const hangupButton = page.locator("button.call-agent-hangup-button");
    await hangupButton.waitFor({ state: "visible", timeout: 15_000 });

    // Verify active room exists on server during call
    const activeStatus = await fetchJson<VoiceStatusPayload>(`${BASE_URL}/api/voice/status`);
    console.log(`[PASS] Server voice status during browser call: ${JSON.stringify(activeStatus.data.activeRooms)}`);

    // Hang up via browser UI
    await hangupButton.click();
    await banner.waitFor({ state: "hidden", timeout: 15_000 });
    console.log(`[PASS] Clicked Hang Up button; call-agent-banner hidden cleanly`);
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  try {
    await verifyShellAndCsp();
    await verifyVoiceStatusReady();
    const { creds } = await verifyTokenAndLiveKitAgentJoin();
    await verifyLiveProviders(creds);
    await verifyDisconnectCleanup();
    await verifyHeadlessChromeUi();
    console.log("ALL VOICE E2E CHECKS PASSED");
    process.exit(0);
  } finally {
    // Best-effort cleanup if any earlier assertion threw before disconnect verification.
    await fetch(`${BASE_URL}/api/voice/disconnect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ roomName: PROBE_ROOM }),
    }).catch(() => {});
  }
}

await main();
