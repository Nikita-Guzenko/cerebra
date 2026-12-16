#!/usr/bin/env bun
/**
 * Read-only diagnostic tracer for Rich (Codex Live voice sessions).
 * Joins voice-conversation.log + filtered ~/.codex/logs_2.sqlite + ovis-front.service journal
 * into one chronological timeline with automatic anomaly detection.
 *
 * Usage:
 *   bun scripts/rich-trace.ts [last | <sessionId> | --list] [--limit N] [--json]
 *   bun scripts/rich-trace.ts --voice-log <path> --codex-db <path> --no-journal
 */

import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface VoiceLogEntry {
  lineNumber: number;
  timestamp: string;
  tsMs: number;
  sessionId: string;
  role: string;
  text: string;
  structured?: Record<string, unknown>;
}

export interface SessionSummary {
  sessionId: string;
  threadId: string | null;
  startLine: number;
  endLine: number;
  startTs: string;
  endTs: string;
  startMs: number;
  endMs: number;
  counts: Record<string, number>;
  entries: VoiceLogEntry[];
}

export interface TimelineEvent {
  timestamp: string;
  tsMs: number;
  source: "voice" | "codex" | "journal";
  kind: string;
  detail: string;
}

export interface TraceAnomaly {
  severity: "warn" | "error";
  code: string;
  timestamp: string;
  message: string;
}

export interface RichTraceReport {
  session: Omit<SessionSummary, "entries"> & { entryCount: number };
  timeline: TimelineEvent[];
  anomalies: TraceAnomaly[];
  sources: {
    voiceLog: string;
    codexDb: string | null;
    journalIncluded: boolean;
  };
}

const VOICE_LINE_RE = /^\[(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z)\]\s+\[([^\]]+)\]\s+([A-Z_]+):\s*(.*)$/;
const NOISY_CODEX_TARGETS = new Set([
  "codex_api::endpoint::realtime_websocket::protocol_frameless_bidi",
  "codex_api::realtime_websocket::wire",
  "codex_api::endpoint::realtime_websocket::methods",
]);

function tryParseJson(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function parseVoiceLogLines(content: string): VoiceLogEntry[] {
  const entries: VoiceLogEntry[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const match = VOICE_LINE_RE.exec(line);
    if (!match) continue;
    const [, timestamp, sessionId, role, text] = match;
    const tsMs = Date.parse(timestamp!);
    if (!Number.isFinite(tsMs)) continue;
    let structured: Record<string, unknown> | undefined;
    if (role === "TOOL_RESULT") {
      structured = tryParseJson(text!);
    } else if (role === "SYSTEM") {
      const spaceIdx = text!.indexOf(" ");
      if (spaceIdx > 0) {
        const jsonPart = tryParseJson(text!.slice(spaceIdx + 1));
        if (jsonPart) structured = { event: text!.slice(0, spaceIdx), ...jsonPart };
      }
    }
    entries.push({
      lineNumber: i + 1,
      timestamp: timestamp!,
      tsMs,
      sessionId: sessionId!,
      role: role!,
      text: text!,
      ...(structured ? { structured } : {}),
    });
  }
  return entries;
}

export function summarizeSessions(entries: VoiceLogEntry[]): SessionSummary[] {
  const map = new Map<string, SessionSummary>();
  const order: string[] = [];

  for (const entry of entries) {
    let summary = map.get(entry.sessionId);
    if (!summary) {
      summary = {
        sessionId: entry.sessionId,
        threadId: null,
        startLine: entry.lineNumber,
        endLine: entry.lineNumber,
        startTs: entry.timestamp,
        endTs: entry.timestamp,
        startMs: entry.tsMs,
        endMs: entry.tsMs,
        counts: {},
        entries: [],
      };
      map.set(entry.sessionId, summary);
      order.push(entry.sessionId);
    }
    summary.endLine = entry.lineNumber;
    if (entry.tsMs < summary.startMs) {
      summary.startMs = entry.tsMs;
      summary.startTs = entry.timestamp;
    }
    if (entry.tsMs > summary.endMs) {
      summary.endMs = entry.tsMs;
      summary.endTs = entry.timestamp;
    }
    summary.counts[entry.role] = (summary.counts[entry.role] ?? 0) + 1;
    if (!summary.threadId && typeof entry.structured?.threadId === "string") {
      summary.threadId = entry.structured.threadId;
    }
    summary.entries.push(entry);
  }

  return order.map((id) => map.get(id)!);
}

export function selectSession(sessions: SessionSummary[], target: string): SessionSummary | null {
  if (sessions.length === 0) return null;
  if (!target || target === "last") {
    const live = sessions.filter((s) => s.sessionId.startsWith("codex-live-"));
    return live.length > 0 ? live[live.length - 1]! : sessions[sessions.length - 1]!;
  }
  const exact = sessions.find((s) => s.sessionId === target);
  if (exact) return exact;
  const suffix = sessions.filter((s) => s.sessionId.includes(target));
  return suffix.length > 0 ? suffix[suffix.length - 1]! : null;
}

function trimBody(text: string, max = 240): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 3).trimEnd()}...`;
}

export function queryCodexEvents(
  dbPath: string,
  windowStartMs: number,
  windowEndMs: number,
  threadId?: string | null
): TimelineEvent[] {
  if (!existsSync(dbPath)) return [];
  const startSec = Math.floor((windowStartMs - 20_000) / 1000);
  const endSec = Math.ceil((windowEndMs + 20_000) / 1000);
  let db: Database;
  try {
    db = new Database(dbPath, { readonly: true });
  } catch {
    return [];
  }
  try {
    const rows = db
      .query(
        `SELECT ts, ts_nanos, level, target, feedback_log_body
         FROM logs
         WHERE ts BETWEEN ?1 AND ?2
         ORDER BY ts ASC, ts_nanos ASC`
      )
      .all(startSec, endSec) as Array<{
      ts: number;
      ts_nanos: number;
      level: string;
      target: string;
      feedback_log_body: string | null;
    }>;

    const events: TimelineEvent[] = [];
    for (const row of rows) {
      if (NOISY_CODEX_TARGETS.has(row.target)) continue;
      const body = row.feedback_log_body ?? "";
      if (!body || body.includes("received realtime conversation event")) continue;
      if (
        threadId &&
        !body.includes(threadId) &&
        !body.includes("realtime conversation transport closed") &&
        row.level !== "WARN" &&
        row.level !== "ERROR"
      ) {
        continue;
      }

      const isRelevant =
        row.level === "WARN" ||
        row.level === "ERROR" ||
        body.includes("realtime_conversation_start") ||
        body.includes("realtime_conversation_close") ||
        body.includes("realtime conversation transport closed") ||
        body.includes("PROACTIVE WORKSPACE UPDATE") ||
        body.includes("DynamicToolResult") ||
        body.includes("codex.turn.reasoning_effort=");
      if (!isRelevant) continue;

      const tsMs = row.ts * 1000 + Math.floor((row.ts_nanos ?? 0) / 1_000_000);
      const timestamp = new Date(tsMs).toISOString();

      let kind = row.level;
      let detail = body;
      const effortMatch = /model=([^\s}]+)\s+codex\.turn\.reasoning_effort=([^\s}]+)/.exec(body);
      if (effortMatch) {
        kind = "TURN_EFFORT";
        detail = `model=${effortMatch[1]} reasoning_effort=${effortMatch[2]}`;
      } else if (body.includes("DynamicToolResult")) {
        kind = "CODEX_TOOL_RESULT";
        const dtr = /DynamicToolResult\s*\{[^}]+\}/.exec(body);
        detail = dtr ? dtr[0] : trimBody(body);
      } else if (body.includes("PROACTIVE WORKSPACE UPDATE")) {
        kind = "CODEX_PROACTIVE";
        const pIdx = body.indexOf("[PROACTIVE WORKSPACE UPDATE");
        detail = trimBody(pIdx >= 0 ? body.slice(pIdx) : body);
      } else if (body.includes("realtime_conversation_start")) {
        kind = "CODEX_RT_START";
        const tid = /thread_id=([0-9a-f-]+)/.exec(body)?.[1];
        detail = tid ? `thread_id=${tid}` : "realtime_conversation_start";
      } else if (body.includes("realtime_conversation_close") || body.includes("transport closed")) {
        kind = "CODEX_RT_CLOSE";
        const tid = /thread_id=([0-9a-f-]+)/.exec(body)?.[1];
        detail = tid ? `thread_id=${tid}` : trimBody(body);
      } else {
        const idx = body.lastIndexOf("}: ");
        detail = trimBody(idx !== -1 ? body.slice(idx + 3) : body);
      }

      events.push({ timestamp, tsMs, source: "codex", kind, detail });
    }
    return events;
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export function queryJournalEvents(windowStartMs: number, windowEndMs: number): TimelineEvent[] {
  const since = new Date(windowStartMs - 15_000).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
  const until = new Date(windowEndMs + 15_000).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
  let proc: ReturnType<typeof Bun.spawnSync>;
  try {
    proc = Bun.spawnSync(
      ["journalctl", "--user", "-u", "ovis-front.service", "--since", since, "--until", until, "-o", "short-iso-precise", "--no-pager"],
      { stdout: "pipe", stderr: "pipe" }
    );
  } catch {
    return [];
  }
  if (proc.exitCode !== 0) return [];

  const events: TimelineEvent[] = [];
  const lines = new TextDecoder().decode(proc.stdout).split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line.includes("[conversation] pane=") || line.includes("[voice] [codex-live-")) continue;
    const interesting =
      line.includes("websocket.failed") ||
      line.includes("client.connection_trace") ||
      line.includes("Stopping ovis-front.service") ||
      line.includes("Started ovis-front.service") ||
      line.includes("prompt:") ||
      /error|warn|fail/i.test(line);
    if (!interesting) continue;
    const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+(?:Z|[+-]\d{2}:?\d{2}))\s+\S+\s+\S+:\s*(.*)$/.exec(line);
    if (!m) continue;
    const tsMs = Date.parse(m[1]!);
    if (!Number.isFinite(tsMs)) continue;
    const kind = line.includes("websocket.failed")
      ? "WS_FAILED"
      : line.includes("client.connection_trace")
        ? "CLIENT_WS_TRACE"
        : line.includes("ovis-front.service")
          ? "SERVICE"
          : "JOURNAL";
    events.push({
      timestamp: new Date(tsMs).toISOString(),
      tsMs,
      source: "journal",
      kind,
      detail: trimBody(m[2]!),
    });
  }
  return events;
}

export function detectAnomalies(session: SessionSummary, timeline: TimelineEvent[]): TraceAnomaly[] {
  const anomalies: TraceAnomaly[] = [];

  for (let i = 0; i < session.entries.length; i += 1) {
    const e = session.entries[i]!;
    if (e.role === "TOOL_RESULT" && e.structured) {
      if (e.structured.ok === false) {
        anomalies.push({
          severity: "error",
          code: "tool_failed",
          timestamp: e.timestamp,
          message: `Tool ${String(e.structured.tool ?? "?")} failed (${String(e.structured.error ?? "ok=false")})`,
        });
      }
      if (e.structured.delivered === false) {
        anomalies.push({
          severity: "warn",
          code: "task_not_delivered",
          timestamp: e.timestamp,
          message: `Spawn/send did not deliver task (${String(e.structured.status ?? "delivered=false")})`,
        });
      }
      if (e.structured.deduplicated === true) {
        anomalies.push({
          severity: "warn",
          code: "send_deduplicated",
          timestamp: e.timestamp,
          message: `Duplicate send suppressed for pane ${String(e.structured.paneId ?? "?")}`,
        });
      }
    }

    if (e.role === "SYSTEM" && e.structured) {
      const ev = String(e.structured.event ?? "");
      if (ev === "SESSION_START") {
        const req = e.structured.requestedEffort;
        const eff = e.structured.effectiveEffort;
        if (typeof req === "string" && typeof eff === "string" && req !== eff) {
          anomalies.push({
            severity: "error",
            code: "effort_mismatch",
            timestamp: e.timestamp,
            message: `Requested effort=${req} but Codex applied effectiveEffort=${eff}`,
          });
        }
      } else if (ev === "BRAIN_EMPTY") {
        anomalies.push({
          severity: "error",
          code: "brain_empty",
          timestamp: e.timestamp,
          message: `Brain returned empty response (finishReason=${String(e.structured.finishReason ?? "?")}, reasoningChars=${String(e.structured.reasoningChars ?? 0)})`,
        });
      } else if (ev === "SKIP_TURN_BLOCKED") {
        anomalies.push({
          severity: "warn",
          code: "skip_turn_blocked",
          timestamp: e.timestamp,
          message: `Blocked false skip_turn on direct address/work utterance: ${String(e.structured.input ?? "")}`,
        });
      } else if (ev === "PIPELINE_ERROR" || ev === "TTS_ERROR" || ev === "STT_ERROR") {
        anomalies.push({
          severity: "error",
          code: ev.toLowerCase(),
          timestamp: e.timestamp,
          message: `${ev}: ${String(e.structured.message ?? "")}`,
        });
      } else if (ev === "CLIENT_EVENT") {
        const kind = String(e.structured.kind ?? "");
        if (kind === "webrtc_state" || kind === "ice_state" || kind === "mic_ended" || kind === "sse_error") {
          anomalies.push({
            severity: "warn",
            code: `client_${kind}`,
            timestamp: e.timestamp,
            message: `Client voice telemetry: ${kind} (${String(e.structured.state ?? e.structured.detail ?? "reported")})`,
          });
        }
      }
    }

    // Flag Braille ASCII-art chrome leaking into proactive completions
    if (e.role === "PROACTIVE" && /[\u2800-\u28FF]{3,}/.test(e.text)) {
      anomalies.push({
        severity: "warn",
        code: "braille_chrome_leak",
        timestamp: e.timestamp,
        message: "Proactive update contained Braille terminal banner art",
      });
    }

    // Flag mid-sentence truncated assistant speech (e.g. max_tokens cutoff ending in preposition)
    if (
      e.role === "ASSISTANT" &&
      /\b(?:waiting for|for|with|to|and|or|the|a|an|that|from|about)\s*$/i.test(e.text.trim()) &&
      !/[.!?…"']\s*$/.test(e.text.trim())
    ) {
      anomalies.push({
        severity: "warn",
        code: "truncated_assistant_reply",
        timestamp: e.timestamp,
        message: `Assistant reply appears truncated mid-sentence: "${e.text.trim().slice(-60)}"`,
      });
    }

    // Flag USER utterances that received no ASSISTANT, TOOL, or SKIP_TURN within 15s
    if (e.role === "USER") {
      let responded = false;
      let supersededByFollowUp = false;
      for (let j = i + 1; j < session.entries.length; j += 1) {
        const next = session.entries[j]!;
        const deltaMs = next.tsMs - e.tsMs;
        if (deltaMs > 15_000) break;
        if (
          next.role === "ASSISTANT" ||
          next.role === "TOOL" ||
          (next.role === "SYSTEM" && next.structured && String(next.structured.event ?? "").startsWith("SKIP_TURN"))
        ) {
          responded = true;
          break;
        }
        if (next.role === "USER" && deltaMs <= 6_000) {
          supersededByFollowUp = true;
          break;
        }
      }
      if (!responded && !supersededByFollowUp) {
        anomalies.push({
          severity: "error",
          code: "unanswered_user_turn",
          timestamp: e.timestamp,
          message: `USER turn got no reply/tool/skip within 15s: "${e.text.trim().slice(0, 80)}"`,
        });
      }
    }

    // Detect inverted TOOL-before-USER timestamp ordering (within 4s, scanning past intermediate TOOL_RESULT/SYSTEM)
    if (e.role === "TOOL") {
      for (let j = i + 1; j < Math.min(session.entries.length, i + 4); j += 1) {
        const next = session.entries[j]!;
        if (next.role === "TOOL_RESULT" || next.role === "SYSTEM") continue;
        const deltaMs = next.tsMs - e.tsMs;
        if (next.role === "USER" && deltaMs >= 0 && deltaMs <= 4_000) {
          anomalies.push({
            severity: "warn",
            code: "tool_before_user_ts",
            timestamp: e.timestamp,
            message: `TOOL logged ${deltaMs}ms before USER transcript completed (async STT completion order)`,
          });
        }
        break;
      }
    }
  }

  for (const ev of timeline) {
    if (ev.source === "codex" && ev.kind === "TURN_EFFORT" && !ev.detail.includes("reasoning_effort=low")) {
      anomalies.push({
        severity: "warn",
        code: "codex_high_effort",
        timestamp: ev.timestamp,
        message: `Codex turn ran non-low effort: ${ev.detail}`,
      });
    } else if (ev.source === "codex" && ev.kind === "CODEX_TOOL_RESULT" && ev.detail.includes("success: false")) {
      anomalies.push({
        severity: "error",
        code: "codex_tool_failure",
        timestamp: ev.timestamp,
        message: `Codex recorded ${ev.detail}`,
      });
    } else if (ev.source === "journal" && (ev.kind === "WS_FAILED" || ev.kind === "SERVICE")) {
      anomalies.push({
        severity: "warn",
        code: `journal_${ev.kind.toLowerCase()}`,
        timestamp: ev.timestamp,
        message: ev.detail,
      });
    }
  }

  return anomalies;
}

export function buildRichTraceReport(options: {
  voiceLogPath: string;
  codexDbPath?: string | null;
  includeJournal?: boolean;
  target?: string;
}): RichTraceReport | null {
  if (!existsSync(options.voiceLogPath)) return null;
  const entries = parseVoiceLogLines(readFileSync(options.voiceLogPath, "utf8"));
  const sessions = summarizeSessions(entries);
  const session = selectSession(sessions, options.target ?? "last");
  if (!session) return null;

  const voiceEvents: TimelineEvent[] = session.entries.map((e) => ({
    timestamp: e.timestamp,
    tsMs: e.tsMs,
    source: "voice",
    kind: e.role,
    detail: `L${e.lineNumber} ${trimBody(e.text, 260)}`,
  }));

  const codexEvents = options.codexDbPath
    ? queryCodexEvents(options.codexDbPath, session.startMs, session.endMs, session.threadId)
    : [];
  const journalEvents = options.includeJournal ? queryJournalEvents(session.startMs, session.endMs) : [];

  const timeline = [...voiceEvents, ...codexEvents, ...journalEvents].sort((a, b) => a.tsMs - b.tsMs);
  const anomalies = detectAnomalies(session, timeline);

  return {
    session: {
      sessionId: session.sessionId,
      threadId: session.threadId,
      startLine: session.startLine,
      endLine: session.endLine,
      startTs: session.startTs,
      endTs: session.endTs,
      startMs: session.startMs,
      endMs: session.endMs,
      counts: session.counts,
      entryCount: session.entries.length,
    },
    timeline,
    anomalies,
    sources: {
      voiceLog: options.voiceLogPath,
      codexDb: options.codexDbPath && existsSync(options.codexDbPath) ? options.codexDbPath : null,
      journalIncluded: Boolean(options.includeJournal),
    },
  };
}

export function formatTraceReport(report: RichTraceReport): string {
  const s = report.session;
  const durSec = ((s.endMs - s.startMs) / 1000).toFixed(1);
  const lines: string[] = [
    `=== Rich Trace: ${s.sessionId} ===`,
    `Window: ${s.startTs} .. ${s.endTs} (${durSec}s) | Lines: L${s.startLine}-L${s.endLine} | Thread: ${s.threadId ?? "unlinked"}`,
    `Counts: ${JSON.stringify(s.counts)}`,
    `Sources: voice=${report.sources.voiceLog} | codex=${report.sources.codexDb ?? "none"} | journal=${report.sources.journalIncluded}`,
    "",
    `--- Anomalies (${report.anomalies.length}) ---`,
  ];
  if (report.anomalies.length === 0) {
    lines.push("  (none detected)");
  } else {
    for (const a of report.anomalies) {
      lines.push(`  [${a.severity.toUpperCase()}] ${a.timestamp.slice(11, 23)}Z ${a.code}: ${a.message}`);
    }
  }
  lines.push("", `--- Timeline (${report.timeline.length} events) ---`);
  for (const ev of report.timeline) {
    lines.push(`  ${ev.timestamp.slice(11, 23)}Z [${ev.source.padEnd(7)}] ${ev.kind.padEnd(16)} ${ev.detail}`);
  }
  return lines.join("\n");
}

function main(): void {
  const args = process.argv.slice(2);
  let target = "last";
  let listMode = false;
  let jsonMode = false;
  let limit = 20;
  let voiceLogPath = process.env.OVIS_VOICE_LOG_PATH || join(homedir(), ".config/herdr/voice-conversation.log");
  let codexDbPath: string | null = join(homedir(), ".codex/logs_2.sqlite");
  let includeJournal = true;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: bun scripts/rich-trace.ts [last | <sessionId> | --list] [options]",
          "Options:",
          "  --list, -l           List recent codex-live sessions",
          "  --limit <N>          Number of sessions to list (default 20)",
          "  --json               Output machine-readable JSON",
          "  --voice-log <path>   Override voice-conversation.log path",
          "  --codex-db <path>    Override ~/.codex/logs_2.sqlite path",
          "  --no-codex           Skip Codex SQLite lookup",
          "  --no-journal         Skip ovis-front.service journalctl lookup",
        ].join("\n")
      );
      return;
    }
    if (arg === "--list" || arg === "-l") listMode = true;
    else if (arg === "--json") jsonMode = true;
    else if (arg === "--no-journal") includeJournal = false;
    else if (arg === "--no-codex") codexDbPath = null;
    else if (arg === "--voice-log" && args[i + 1]) voiceLogPath = args[++i]!;
    else if (arg === "--codex-db" && args[i + 1]) codexDbPath = args[++i]!;
    else if (arg === "--limit" && args[i + 1]) limit = Math.max(1, Number(args[++i]!) || 20);
    else if (!arg.startsWith("-")) target = arg;
  }

  if (!existsSync(voiceLogPath)) {
    console.error(`Voice log not found: ${voiceLogPath}`);
    process.exit(1);
  }

  if (listMode) {
    const entries = parseVoiceLogLines(readFileSync(voiceLogPath, "utf8"));
    const sessions = summarizeSessions(entries).filter((s) => s.sessionId.startsWith("codex-live-")).slice(-limit);
    if (jsonMode) {
      console.log(JSON.stringify(sessions.map(({ entries: _e, ...rest }) => rest), null, 2));
      return;
    }
    for (const s of sessions) {
      const durSec = ((s.endMs - s.startMs) / 1000).toFixed(0);
      console.log(`${s.sessionId.padEnd(22)} L${String(s.startLine).padStart(4)}-L${String(s.endLine).padEnd(4)} ${s.startTs} (${durSec}s) thread=${s.threadId ?? "-"} ${JSON.stringify(s.counts)}`);
    }
    return;
  }

  const report = buildRichTraceReport({ voiceLogPath, codexDbPath, includeJournal, target });
  if (!report) {
    console.error(`No matching Rich session found for "${target}" in ${voiceLogPath}`);
    process.exit(1);
  }

  console.log(jsonMode ? JSON.stringify(report, null, 2) : formatTraceReport(report));
}

if (import.meta.main) {
  main();
}
