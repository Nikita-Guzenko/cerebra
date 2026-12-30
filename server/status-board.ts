import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { UNKNOWN_STATUS_BOARD, UNKNOWN_STATUS_PULSE, type StatusBoardData, type StatusEngineUnit, type StatusGpu, type StatusHealthCheck, type StatusJob, type StatusPulseData, type StatusSection } from "../shared/project-board.ts";

const runStatus = promisify(execFile);

export const UNKNOWN_STATUS: StatusBoardData = UNKNOWN_STATUS_BOARD;

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown): number | null | undefined => value === null || value === undefined ? null
  : typeof value === "number" && Number.isFinite(value) ? value : undefined;
const text = (value: unknown): string | null | undefined => value === null || value === undefined ? null
  : typeof value === "string" ? value : undefined;
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  allowed.includes(value as T) ? value as T : undefined;

/** undefined = the field has the wrong type: the whole section is then unknown, never half shown */
function fields<T>(row: Row, spec: { [K in keyof T]: (value: unknown) => T[K] | undefined }): T | undefined {
  const out = {} as T;
  for (const key of Object.keys(spec) as (keyof T)[]) {
    const value = spec[key](row[key as string]);
    if (value === undefined) return undefined;
    out[key] = value;
  }
  return out;
}

const required = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

const JOB = {
  id: required, issue: required, issue_title: text, name: required,
  state: (v: unknown) => oneOf(v, ["running", "stalled", "unknown", "done"] as const),
  value: num, target: num, percent: num, rate_per_hour: num, eta_hours: num, moved_at: num, value_since: num,
};
const ENGINE = {
  name: required, state: (v: unknown) => oneOf(v, ["running", "idle", "failed", "missing", "unknown"] as const),
  since: num, exit_status: text,
};
const GPU = {
  name: required, state: (v: unknown) => oneOf(v, ["up", "down", "unknown"] as const),
  model: text, running: num, waiting: num, tokens_per_second: num, detail: text,
};

const HEALTH = {
  name: required, status: (v: unknown) => oneOf(v, ["ok", "down", "unknown"] as const), text: required, fixed: text,
};

function section<T>(value: unknown, list: string, spec: { [K in keyof T]: (value: unknown) => T[K] | undefined }): StatusSection<T> {
  if (!isRow(value) || value["status"] !== "ok" || !Array.isArray(value[list])) return { status: "unknown", rows: [] };
  const rows: T[] = [];
  for (const entry of value[list] as unknown[]) {
    const row = isRow(entry) ? fields<T>(entry, spec) : undefined;
    if (row === undefined) return { status: "unknown", rows: [] };
    rows.push(row);
  }
  return { status: "ok", rows };
}

/** review 2, 3 Dec 2026: keep health-watch's run time, so the drawer can expire the line by itself */
function healthSection(value: unknown): StatusBoardData["health"] {
  const rows = section<StatusHealthCheck>(value, "checks", HEALTH);
  const at = isRow(value) ? value["generated_at"] : undefined;
  if (rows.status !== "ok" || typeof at !== "number" || !Number.isFinite(at)) return { status: "unknown", rows: [], generated_at: null };
  return { ...rows, generated_at: at };
}

const intNonNeg = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;
const boolVal = (v: unknown): boolean | undefined =>
  typeof v === "boolean" ? v : undefined;

function pulseSection(value: unknown): StatusPulseData {
  if (!isRow(value) || value["status"] !== "ok") return UNKNOWN_STATUS_PULSE;
  const at = value["generated_at"];
  if (typeof at !== "number" || !Number.isFinite(at)) return UNKNOWN_STATUS_PULSE;
  const parsed = fields(value, {
    active_routines: intNonNeg,
    total_routines: intNonNeg,
    wakes_24h: intNonNeg,
    idle_skips_24h: intNonNeg,
    paused_noop: intNonNeg,
    paused_error: intNonNeg,
    pending_suggestions: intNonNeg,
    held_digest_count: intNonNeg,
    muted_unanswered: (v: unknown) => v === undefined ? 0 : intNonNeg(v),
    estop: (v: unknown) => v === undefined ? false : boolVal(v),
    pause_all: (v: unknown) => v === undefined ? false : boolVal(v),
  });
  if (parsed === undefined) return UNKNOWN_STATUS_PULSE;
  return { status: "ok", generated_at: at, ...parsed };
}

/** The status-alerts snapshot as the drawer shows it; anything malformed reads as unknown, section by section. */
export function parseStatusBoard(value: unknown): StatusBoardData {
  if (!isRow(value) || typeof value["generated_at"] !== "number" || !Number.isFinite(value["generated_at"])) return UNKNOWN_STATUS;
  const jobs = section<StatusJob>(value["jobs"], "rows", JOB);
  const hidden = isRow(value["jobs"]) ? num(value["jobs"]["hidden_stale"]) : null;
  return {
    status: "ok", generated_at: value["generated_at"],
    jobs: { ...jobs, hidden_stale: jobs.status === "ok" ? hidden ?? null : null },
    engine: section<StatusEngineUnit>(value["engine"], "units", ENGINE),
    gpu: section<StatusGpu>(value["gpu"], "servers", GPU),
    // NIK-851: health-watch's checks, added by `status-alerts board`; an older status-alerts has none → unknown
    health: healthSection(value["health"]),
    // Stage 3 ovis-pulse summary; missing or malformed → unknown
    pulse: pulseSection(value["pulse"]),
  };
}

/** 3 Dec 2026 (NIK-834): only `board --json`, which reads the stored snapshot; the timer probes, never Ovis. */
export async function readStatusBoard(binary = join(homedir(), ".local/bin/status-alerts"), timeout = 3000, env = process.env): Promise<StatusBoardData> {
  try {
    const { stdout } = await runStatus(binary, ["board", "--json"], { timeout, maxBuffer: 4 * 1024 * 1024, env });
    return parseStatusBoard(JSON.parse(stdout));
  } catch {
    // a missing CLI, no snapshot yet, a timeout or bad JSON: unknown, independently of Linear and foreman
    return UNKNOWN_STATUS;
  }
}
