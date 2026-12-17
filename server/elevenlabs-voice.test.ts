import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ElevenLabsVoiceService } from "./elevenlabs-voice.ts";

let stateDir: string;

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), "cerebra-eleven-test-"));
});

afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true });
});

describe("ElevenLabsVoiceService", () => {
  it("reports unconfigured initially and returns 412 for signed-url", async () => {
    const svc = new ElevenLabsVoiceService({ stateDir, env: {} });
    const statusRes = await svc.handleRequest(new Request("http://localhost/api/eleven-hq/status"), "/api/eleven-hq/status");
    const statusJson = (await statusRes.json()) as { configured: boolean; hasApiKey: boolean; hasAgent: boolean };
    expect(statusRes.status).toBe(200);
    expect(statusJson.configured).toBe(false);
    expect(statusJson.hasApiKey).toBe(false);
    expect(statusJson.hasAgent).toBe(false);

    const signedRes = await svc.handleRequest(new Request("http://localhost/api/eleven-hq/signed-url"), "/api/eleven-hq/signed-url");
    expect(signedRes.status).toBe(412);
    const signedJson = (await signedRes.json()) as { needsSetup?: boolean };
    expect(signedJson.needsSetup).toBe(true);
  });

  it("creates tools and agent via 1-click setup, persists 0600 config, and never leaks raw apiKey", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    let toolCounter = 0;

    const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method || "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      calls.push({ url, method, body });

      if (url.endsWith("/voices") && method === "GET") {
        return Response.json({ voices: [{ voice_id: "v_custom_1", name: "Custom Voice" }] });
      }
      if (url.endsWith("/convai/tools") && method === "GET") {
        return Response.json({ tools: [] });
      }
      if (url.endsWith("/convai/tools") && method === "POST") {
        toolCounter += 1;
        return Response.json({ id: `tool_${toolCounter}` });
      }
      if (url.endsWith("/convai/agents/create") && method === "POST") {
        return Response.json({ agent_id: "agent_mock_123" });
      }
      if (url.includes("/convai/conversation/get-signed-url")) {
        return Response.json({ signed_url: "wss://mock.elevenlabs.io/convai?sig=ok" });
      }
      return new Response("Not found", { status: 404 });
    };

    const svc = new ElevenLabsVoiceService({
      stateDir,
      env: { ELEVENLABS_API_BASE: "https://mock.elevenlabs.local/v1" },
      fetchImpl: mockFetch,
      sessionSnapshot: () => ({
        tabs: [{ tab_id: "t1", title: "backend" }],
        panes: [{ pane_id: "p1", tab_id: "t1", title: "api", agent: "codex", agent_status: "working" }],
      } as never),
    });

    const setupRes = await svc.handleRequest(
      new Request("http://localhost/api/eleven-hq/setup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          apiKey: "mock-eleven-key-123456",
          voiceId: "v_custom_1",
          voiceName: "Custom Voice",
          language: "ru",
        }),
      }),
      "/api/eleven-hq/setup"
    );

    expect(setupRes.status).toBe(200);
    const setupJson = (await setupRes.json()) as Record<string, unknown>;
    expect(setupJson.configured).toBe(true);
    expect(setupJson.agentId).toBe("agent_mock_123");
    expect(setupJson.language).toBe("ru");
    expect(setupJson.voiceId).toBe("v_custom_1");
    expect(JSON.stringify(setupJson)).not.toContain("mock-eleven-key-123456");

    const createCall = calls.find((c) => c.url.endsWith("/convai/agents/create") && c.method === "POST");
    expect(createCall?.body).toBeDefined();
    const createPayload = JSON.parse(createCall!.body!) as {
      conversation_config: {
        conversation: { max_duration_seconds: number };
        turn: { turn_timeout: number; silence_end_call_timeout: number; soft_timeout_config: { timeout_seconds: number } };
        agent: { prompt: { prompt: string } };
      };
      platform_settings: {
        overrides: { conversation_config_override: { agent: { first_message: boolean } } };
      };
    };
    expect(createPayload.conversation_config.conversation.max_duration_seconds).toBe(3600);
    expect(createPayload.conversation_config.turn.turn_timeout).toBe(-1);
    expect(createPayload.conversation_config.turn.silence_end_call_timeout).toBe(-1);
    expect(createPayload.conversation_config.turn.soft_timeout_config.timeout_seconds).toBe(-1);
    expect(createPayload.conversation_config.agent.prompt.prompt).toContain("Правило тишины");
    expect(createPayload.platform_settings.overrides.conversation_config_override.agent.first_message).toBe(true);

    const cfgPath = join(stateDir, "elevenlabs-voice.json");
    const mode = statSync(cfgPath).mode & 0o777;
    expect(mode).toBe(0o600);
    const saved = JSON.parse(readFileSync(cfgPath, "utf8")) as { agentId: string; apiKey: string; language: string };
    expect(saved.agentId).toBe("agent_mock_123");
    expect(saved.apiKey).toBe("mock-eleven-key-123456");
    expect(saved.language).toBe("ru");

    const signedRes = await svc.handleRequest(new Request("http://localhost/api/eleven-hq/signed-url"), "/api/eleven-hq/signed-url");
    const signedJson = (await signedRes.json()) as { ok: boolean; signed_url: string };
    expect(signedRes.status).toBe(200);
    expect(signedJson.ok).toBe(true);
    expect(signedJson.signed_url).toBe("wss://mock.elevenlabs.io/convai?sig=ok");

    const briefRes = await svc.handleRequest(new Request("http://localhost/api/eleven-hq/fleet-brief"), "/api/eleven-hq/fleet-brief");
    const briefJson = (await briefRes.json()) as { ok: boolean; brief: string };
    expect(briefJson.ok).toBe(true);
    expect(briefJson.brief).toContain("backend");

    const resetRes = await svc.handleRequest(
      new Request("http://localhost/api/eleven-hq/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clearKey: true }),
      }),
      "/api/eleven-hq/reset"
    );
    const resetJson = (await resetRes.json()) as { configured: boolean; hasApiKey: boolean };
    expect(resetJson.configured).toBe(false);
    expect(resetJson.hasApiKey).toBe(false);
  });
});
