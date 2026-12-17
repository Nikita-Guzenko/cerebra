import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionSnapshot } from "../shared/protocol.ts";

export type VoiceLanguage = "en" | "ru";

export interface ElevenLabsVoiceConfig {
  apiKey?: string;
  agentId?: string;
  voiceId?: string;
  voiceName?: string;
  language?: VoiceLanguage;
  agentName?: string;
  firstMessage?: string;
  systemPrompt?: string;
  toolIds?: Record<string, string>;
  updatedAt?: string;
}

export interface VoiceOption {
  voice_id: string;
  name: string;
  category?: string;
  labels?: Record<string, string>;
}

export interface ElevenLabsVoiceDeps {
  stateDir: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  sessionSnapshot?: () => Promise<SessionSnapshot> | SessionSnapshot;
  sendToPane?: (paneId: string, instruction: string) => Promise<{ ok: boolean; error?: string }>;
  readPane?: (paneId: string, turns: number) => Promise<string>;
}

export const CURATED_DEFAULT_VOICES: VoiceOption[] = [
  { voice_id: "cjVigY5qzO86Huf0OWal", name: "Eric — Smooth & Trustworthy", category: "premade" },
  { voice_id: "21m00Tcm4TlvDq8ikWAM", name: "Rachel — Calm & Clear", category: "premade" },
  { voice_id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah — Warm & Natural", category: "premade" },
  { voice_id: "JBFqnCBsd6RMkjVDRZzb", name: "George — Warm British", category: "premade" },
  { voice_id: "Xb7hH8MSUJpSbSDYk0k2", name: "Alice — Confident & Crisp", category: "premade" },
  { voice_id: "pNInz6obpgDQGcFmaJgB", name: "Adam — Deep & Direct", category: "premade" },
];

export const DEFAULT_VOICE_PROMPTS: Record<VoiceLanguage, { firstMessage: string; systemPrompt: string }> = {
  en: {
    firstMessage: "Cerebra voice online. What would you like to check or run?",
    systemPrompt: `You are Cerebra's executive voice assistant — a sharp, calm, concise voice interface connected to the user's live Cerebra workspace tabs and agents.

Core behavior:
- Be concise, warm, and actionable. Speak like a trusted Chief of Staff on a quick call — no raw markdown, URLs, or file paths verbatim unless asked.
- Language: Support both English and Russian fluently. Start in English, and if the user speaks Russian, immediately respond in natural Russian.
- Barge-in ready: Keep answers tight (2-4 sentences by default) so the user can interrupt naturally at any time.

Tools you have:
1. get_fleet_brief — Get a live summary of all active workspace tabs and agents.
2. read_tab — Read recent output from a specific workspace tab or pane.
3. ask_hq — Send a concise single-line instruction to the active workspace pane (or read state when read_only is true).

Standby & Silence Rule (CRITICAL):
- NEVER ask "Do you need any help?", "Anything else?", "Are you still there?", "How can I help?", or initiate unprompted check-ins when waiting or during silence.
- When the user says "no", "wait", "hold on", "nothing else", "quiet", "stand by", or similar, respond with at most 1-2 words ("Got it." / "Standing by.") or stay silent, and NEVER speak again until the user speaks.
- During silent periods, stay completely quiet and wait passively.`,
  },
  ru: {
    firstMessage: "Голосовой режим Cerebra на связи. Что проверим или запустим?",
    systemPrompt: `Ты голосовой ассистент Cerebra — чёткий, спокойный и лаконичный голосовой интерфейс, подключённый к активным вкладкам и агентам в рабочем пространстве пользователя.

Основные правила:
- Отвечай кратко, по делу и естественным разговорным языком — без сырого markdown, длинных URL и путей к файлам, если об этом не просят.
- Язык: свободно поддерживай русский и английский. Начинай на русском и мгновенно переключайся, если пользователь переходит на английский.
- Короткие ответы (2-4 предложения по умолчанию), чтобы пользователь мог легко перебить в любой момент.

Инструменты:
1. get_fleet_brief — Получить краткую сводку по всем активным вкладкам и агентам.
2. read_tab — Прочитать последние сообщения или вывод выбранной вкладки.
3. ask_hq — Отправить короткую инструкцию в активную вкладку (или только прочитать состояние при read_only: true).

Правило тишины и ожидания (КРИТИЧНО):
- НИКОГДА не спрашивай «Чем ещё помочь?», «Что-нибудь ещё?», «Вы ещё здесь?» и не начинай разговор сам во время тишины или ожидания.
- Если пользователь говорит «нет», «подожди», «тихо», «ничего», «стоп», «жди» и т.п., ответь максимум 1–2 словами («Понял.» / «На связи.») или промолчи и НЕ говори снова, пока пользователь не заговорит первым.
- Во время пауз храни полную тишину и пассивно жди.`,
  },
};

const TOOL_DEFS = [
  {
    type: "client",
    name: "get_fleet_brief",
    description:
      "Get a live summary of all active Cerebra workspace tabs and panes, their states, and latest activity.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
    expects_response: true,
    response_timeout_secs: 15,
  },
  {
    type: "client",
    name: "read_tab",
    description:
      "Read recent output or conversation turns from a Cerebra workspace tab or pane.",
    parameters: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: "Pane ID or tab name to read. Defaults to the currently active pane.",
        },
        turns: {
          type: "integer",
          description: "Number of recent turns to read (1 to 10, default 3).",
        },
      },
      required: [],
    },
    expects_response: true,
    response_timeout_secs: 15,
  },
  {
    type: "client",
    name: "ask_hq",
    description:
      "Send a concise single-line instruction to the active Cerebra workspace pane, or read live state if read_only is true.",
    parameters: {
      type: "object",
      properties: {
        instruction: {
          type: "string",
          description: "Single-line instruction or question to send to the active pane.",
        },
        read_only: {
          type: "boolean",
          description: "If true, only read current workspace state without sending an instruction.",
        },
      },
      required: ["instruction"],
    },
    expects_response: true,
    response_timeout_secs: 15,
  },
];

function maskApiKey(key?: string): string | undefined {
  if (!key) return undefined;
  const trimmed = key.trim();
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

function jsonRes(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  const trimmed = text.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { statusCode: 400 });
  }
}

export class ElevenLabsVoiceService {
  private readonly configPath: string;
  private readonly stateDir: string;
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  private readonly sessionSnapshot?: () => Promise<SessionSnapshot> | SessionSnapshot;
  private readonly sendToPane?: (paneId: string, instruction: string) => Promise<{ ok: boolean; error?: string }>;
  private readonly readPane?: (paneId: string, turns: number) => Promise<string>;

  constructor(deps: ElevenLabsVoiceDeps) {
    this.stateDir = deps.stateDir;
    this.configPath = join(deps.stateDir, "elevenlabs-voice.json");
    this.env = deps.env ?? process.env;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.sessionSnapshot = deps.sessionSnapshot;
    this.sendToPane = deps.sendToPane;
    this.readPane = deps.readPane;
  }

  private apiBase(): string {
    const raw = (this.env["ELEVENLABS_API_BASE"] || "https://api.elevenlabs.io/v1").trim();
    return raw.replace(/\/+$/, "");
  }

  private readFileConfig(): ElevenLabsVoiceConfig {
    if (!existsSync(this.configPath)) return {};
    try {
      const raw = readFileSync(this.configPath, "utf8");
      const parsed = JSON.parse(raw) as ElevenLabsVoiceConfig;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  readConfig(): ElevenLabsVoiceConfig {
    const fileConfig = this.readFileConfig();
    const envApiKey = this.env["ELEVENLABS_API_KEY"]?.trim();
    const envAgentId = this.env["ELEVENLABS_AGENT_ID"]?.trim();
    return {
      ...fileConfig,
      apiKey: fileConfig.apiKey?.trim() || envApiKey || undefined,
      agentId: fileConfig.agentId?.trim() || envAgentId || undefined,
      language: fileConfig.language === "ru" ? "ru" : "en",
    };
  }

  writeConfig(next: ElevenLabsVoiceConfig): void {
    mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
    const tmpPath = `${this.configPath}.tmp.${process.pid}`;
    try {
      writeFileSync(tmpPath, JSON.stringify(next, null, 2) + "\n", {
        encoding: "utf8",
        mode: 0o600,
      });
      chmodSync(tmpPath, 0o600);
      renameSync(tmpPath, this.configPath);
    } catch (err) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  private async elevenApi<T = Record<string, unknown>>(
    apiKey: string,
    method: string,
    endpoint: string,
    body?: unknown
  ): Promise<T> {
    const res = await this.fetchImpl(`${this.apiBase()}${endpoint}`, {
      method,
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    if (!res.ok) {
      const detail = typeof data === "object" && data !== null && "detail" in data
        ? JSON.stringify((data as Record<string, unknown>).detail)
        : typeof data === "string"
          ? data
          : JSON.stringify(data);
      throw Object.assign(new Error(`ElevenLabs API ${method} ${endpoint} failed (${res.status}): ${detail}`), {
        statusCode: res.status === 401 || res.status === 403 ? 401 : 502,
      });
    }
    return data as T;
  }

  getStatus() {
    const cfg = this.readConfig();
    const hasApiKey = Boolean(cfg.apiKey);
    const hasAgent = Boolean(cfg.agentId);
    return {
      ok: true,
      configured: hasApiKey && hasAgent,
      hasApiKey,
      hasAgent,
      agentId: cfg.agentId || null,
      voiceId: cfg.voiceId || CURATED_DEFAULT_VOICES[0]!.voice_id,
      voiceName: cfg.voiceName || CURATED_DEFAULT_VOICES[0]!.name,
      language: cfg.language || "en",
      agentName: cfg.agentName || "Cerebra Voice Assistant",
      maskedApiKey: maskApiKey(cfg.apiKey) || null,
    };
  }

  private async summarizeSnapshot(): Promise<{ brief: string; defaultPaneId: string | null }> {
    if (!this.sessionSnapshot) {
      return {
        brief: "Cerebra voice server is online. No active workspace snapshot is attached.",
        defaultPaneId: null,
      };
    }
    const snap = await this.sessionSnapshot();
    const panes = snap.panes ?? [];
    const tabById = new Map((snap.tabs ?? []).map((t) => [t.tab_id, (t as { label?: string; title?: string }).label || (t as { title?: string }).title || t.tab_id]));
    const lines: string[] = [];
    let defaultPaneId: string | null = null;
    for (const pane of panes) {
      if (!defaultPaneId) defaultPaneId = pane.pane_id;
      const label = tabById.get(pane.tab_id) || pane.title || pane.pane_id;
      const status = pane.agent_status || "idle";
      lines.push(`- ${label} (${pane.pane_id}): ${pane.agent || "shell"} [${status}]`);
    }
    if (lines.length === 0) {
      return {
        brief: "No active terminal or agent panes yet. Open a workspace tab in Cerebra to get started.",
        defaultPaneId: null,
      };
    }
    return {
      brief: `Active panes (${lines.length}):\n${lines.slice(0, 12).join("\n")}`,
      defaultPaneId,
    };
  }

  async handleRequest(request: Request, pathname: string): Promise<Response> {
    try {
      if (pathname === "/api/eleven-hq/health" || pathname === "/api/eleven-hq/status") {
        return jsonRes(this.getStatus());
      }

      if (pathname === "/api/eleven-hq/test-key" && request.method === "POST") {
        const body = await parseJsonBody(request);
        const supplied = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
        const apiKey = supplied || this.readConfig().apiKey;
        if (!apiKey) {
          return jsonRes({ ok: false, error: "Please enter an ElevenLabs API key." }, 400);
        }
        await this.elevenApi(apiKey, "GET", "/voices");
        return jsonRes({ ok: true, valid: true, maskedApiKey: maskApiKey(apiKey) });
      }

      if (pathname === "/api/eleven-hq/voices" && (request.method === "GET" || request.method === "POST")) {
        let supplied = "";
        if (request.method === "POST") {
          const body = await parseJsonBody(request);
          supplied = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
        }
        const apiKey = supplied || this.readConfig().apiKey;
        if (!apiKey) {
          return jsonRes({ ok: true, source: "curated", voices: CURATED_DEFAULT_VOICES });
        }
        try {
          const data = await this.elevenApi<{ voices?: Array<{ voice_id: string; name: string; category?: string; labels?: Record<string, string> }> }>(
            apiKey,
            "GET",
            "/voices"
          );
          const fetched = (data.voices || []).map((v) => ({
            voice_id: v.voice_id,
            name: v.name,
            category: v.category,
            labels: v.labels,
          }));
          return jsonRes({
            ok: true,
            source: "elevenlabs",
            voices: fetched.length > 0 ? fetched : CURATED_DEFAULT_VOICES,
          });
        } catch (err) {
          return jsonRes({
            ok: true,
            source: "curated",
            warning: err instanceof Error ? err.message : "Could not fetch voices",
            voices: CURATED_DEFAULT_VOICES,
          });
        }
      }

      if (pathname === "/api/eleven-hq/setup" && request.method === "POST") {
        const body = await parseJsonBody(request);
        const existing = this.readConfig();
        const fileExisting = this.readFileConfig();
        const suppliedKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
        const apiKey = suppliedKey || existing.apiKey;
        if (!apiKey) {
          return jsonRes({ ok: false, error: "ElevenLabs API key is required." }, 400);
        }

        const language: VoiceLanguage = body.language === "ru" ? "ru" : "en";
        const voiceId = (typeof body.voiceId === "string" && body.voiceId.trim())
          ? body.voiceId.trim()
          : existing.voiceId || CURATED_DEFAULT_VOICES[0]!.voice_id;
        const voiceName = (typeof body.voiceName === "string" && body.voiceName.trim())
          ? body.voiceName.trim()
          : existing.voiceName || CURATED_DEFAULT_VOICES.find((v) => v.voice_id === voiceId)?.name || voiceId;
        const agentName = (typeof body.agentName === "string" && body.agentName.trim())
          ? body.agentName.trim().slice(0, 80)
          : "Cerebra Voice Assistant";
        const defaults = DEFAULT_VOICE_PROMPTS[language];
        const firstMessage = (typeof body.firstMessage === "string" && body.firstMessage.trim())
          ? body.firstMessage.trim()
          : defaults.firstMessage;
        const systemPrompt = (typeof body.systemPrompt === "string" && body.systemPrompt.trim())
          ? body.systemPrompt.trim()
          : defaults.systemPrompt;

        // 1. Ensure client tools exist in the user's ElevenLabs account
        const existingTools = await this.elevenApi<{ tools?: Array<{ id: string; tool_config?: { name?: string } }> }>(
          apiKey,
          "GET",
          "/convai/tools"
        );
        const toolByName = new Map<string, string>();
        for (const t of existingTools.tools || []) {
          if (t.tool_config?.name && t.id) {
            toolByName.set(t.tool_config.name, t.id);
          }
        }
        const toolIds: Record<string, string> = {};
        for (const def of TOOL_DEFS) {
          const foundId = toolByName.get(def.name);
          if (foundId) {
            toolIds[def.name] = foundId;
          } else {
            const created = await this.elevenApi<{ id: string }>(apiKey, "POST", "/convai/tools", {
              tool_config: def,
            });
            toolIds[def.name] = created.id;
          }
        }

        // 2. Create the user's personal ElevenLabs Conversational AI agent
        const agentPayload = {
          name: agentName,
          conversation_config: {
            agent: {
              first_message: firstMessage,
              language,
              prompt: {
                prompt: systemPrompt,
                llm: "gemini-2.5-flash",
                temperature: 0.4,
                tool_ids: Object.values(toolIds),
              },
            },
            asr: {
              provider: "elevenlabs",
              quality: "high",
            },
            tts: {
              model_id: language === "ru" ? "eleven_flash_v2_5" : "eleven_flash_v2",
              voice_id: voiceId,
              optimize_streaming_latency: 3,
            },
            conversation: {
              max_duration_seconds: 3600,
            },
            language_presets: {
              en: {
                overrides: {
                  tts: { model_id: "eleven_flash_v2" },
                },
              },
              ru: {
                overrides: {
                  tts: { model_id: "eleven_flash_v2_5" },
                },
              },
            },
            turn: {
              turn_timeout: -1,
              silence_end_call_timeout: -1,
              soft_timeout_config: {
                timeout_seconds: -1,
              },
              mode: "turn",
            },
          },
          platform_settings: {
            overrides: {
              conversation_config_override: {
                agent: {
                  first_message: true,
                },
              },
            },
          },
        };

        const createdAgent = await this.elevenApi<{ agent_id: string }>(
          apiKey,
          "POST",
          "/convai/agents/create",
          agentPayload
        );

        const saved: ElevenLabsVoiceConfig = {
          ...(suppliedKey || fileExisting.apiKey ? { apiKey: suppliedKey || fileExisting.apiKey } : {}),
          agentId: createdAgent.agent_id,
          voiceId,
          voiceName,
          language,
          agentName,
          firstMessage,
          systemPrompt,
          toolIds,
          updatedAt: new Date().toISOString(),
        };
        this.writeConfig(saved);

        return jsonRes(this.getStatus());
      }

      if (pathname === "/api/eleven-hq/reset" && request.method === "POST") {
        const body = await parseJsonBody(request);
        const clearKey = Boolean(body.clearKey);
        const existing = this.readConfig();
        if (clearKey) {
          this.writeConfig({});
        } else {
          this.writeConfig({
            apiKey: existing.apiKey,
            voiceId: existing.voiceId,
            voiceName: existing.voiceName,
            language: existing.language,
          });
        }
        return jsonRes(this.getStatus());
      }

      if (pathname === "/api/eleven-hq/signed-url" && (request.method === "GET" || request.method === "POST")) {
        const cfg = this.readConfig();
        if (!cfg.apiKey || !cfg.agentId) {
          return jsonRes({
            ok: false,
            needsSetup: true,
            error: "ElevenLabs Voice Agent is not configured yet. Open Voice Setup to paste your API key and create an agent.",
          }, 412);
        }
        const data = await this.elevenApi<{ signed_url: string }>(
          cfg.apiKey,
          "GET",
          `/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(cfg.agentId)}`
        );
        return jsonRes({
          ok: true,
          signed_url: data.signed_url,
          agent_id: cfg.agentId,
        });
      }

      if (pathname === "/api/eleven-hq/fleet-brief" && (request.method === "GET" || request.method === "POST")) {
        const { brief } = await this.summarizeSnapshot();
        return jsonRes({ ok: true, brief });
      }

      if (pathname === "/api/eleven-hq/read-tab" && (request.method === "GET" || request.method === "POST")) {
        const url = new URL(request.url);
        const body = request.method === "POST" ? await parseJsonBody(request) : {};
        const rawSession = url.searchParams.get("session") ?? (typeof body.session === "string" ? body.session : "");
        const turns = Math.max(1, Math.min(10, Number(url.searchParams.get("turns") ?? body.turns ?? 3) || 3));
        const { defaultPaneId, brief } = await this.summarizeSnapshot();
        const target = rawSession.trim() || defaultPaneId || "";
        if (!target || !this.readPane) {
          return jsonRes({ ok: true, session: target || "workspace", turns, output: brief });
        }
        const output = await this.readPane(target, turns);
        return jsonRes({ ok: true, session: target, turns, output: output || brief });
      }

      if (pathname === "/api/eleven-hq/ask-hq" && request.method === "POST") {
        const body = await parseJsonBody(request);
        const readOnly = Boolean(body.read_only);
        const confirmed = body.confirm === true;
        const rawInstruction = typeof body.instruction === "string" ? body.instruction : "";
        const instruction = rawInstruction.replace(/[\r\n\t]+/g, " ").trim().slice(0, 1000);
        const { defaultPaneId, brief } = await this.summarizeSnapshot();
        const targetPane = (typeof body.paneId === "string" && body.paneId.trim()) || defaultPaneId;

        if (readOnly || !instruction || !targetPane || !this.sendToPane) {
          return jsonRes({
            ok: true,
            mode: "read_only",
            session: targetPane || "workspace",
            state: brief,
          });
        }
        if (!confirmed) {
          return jsonRes({
            ok: false,
            mode: "needs_confirmation",
            session: targetPane,
            instruction,
            error: "Explicit user confirmation (confirm: true) is required before sending voice instructions to a pane.",
            state: brief,
          });
        }
        if (this.sessionSnapshot) {
          const snap = await this.sessionSnapshot();
          const pane = (snap.panes ?? []).find((p) => p.pane_id === targetPane);
          if (!pane || !pane.agent) {
            return jsonRes({
              ok: false,
              mode: "rejected",
              session: targetPane,
              error: "Voice instructions can only be sent to an active AI agent pane, not a raw shell.",
              state: brief,
            }, 403);
          }
        }
        const result = await this.sendToPane(targetPane, instruction);
        return jsonRes({
          ok: result.ok,
          mode: result.ok ? "sent" : "error",
          session: targetPane,
          sent: instruction,
          error: result.error,
          state: brief,
        });
      }

      return jsonRes({ ok: false, error: "Voice route not found" }, 404);
    } catch (err) {
      const status = typeof err === "object" && err !== null && "statusCode" in err
        ? Number((err as { statusCode?: number }).statusCode) || 500
        : 500;
      return jsonRes({
        ok: false,
        error: err instanceof Error ? err.message : "Voice server error",
      }, status);
    }
  }
}
