import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  MissionAgentItem,
  MissionAgentState,
  MissionAuthHoldItem,
  MissionCardItem,
  MissionControlPayload,
  MissionWaitingItem,
} from "../shared/mission-control.ts";
import type { HerdrPane } from "../shared/protocol.ts";
import { authHoldStateDir, type AuthHoldSessionRecord } from "./auth-hold-routes.ts";
import { readExecutiveState } from "./executive-state.ts";
import { paneSendKeys, paneSendText } from "./herdr/client.ts";

const DEFAULT_AGENT_STATE_DIR = join(homedir(), ".local/state/mission-control/agents");
const VALID_STATES = new Set<MissionAgentState>(["WORKING", "WAITING_USER", "BLOCKED_ERROR", "QUEUED", "DONE"]);
const STALE_SILENT_SEC = 120;

interface RawHookRecord {
  pane_id?: unknown;
  project?: unknown;
  cwd?: unknown;
  state?: unknown;
  ticker?: unknown;
  tool_name?: unknown;
  needs_human?: unknown;
  question?: unknown;
  options?: unknown;
  waiting_since?: unknown;
  progress_done?: unknown;
  progress_total?: unknown;
  updated_at?: unknown;
}

const EXPERT_HINTS: Array<[RegExp, string]> = [
  [/seo[- ]?playbook|geo/i, "seo-geo"],
  [/cerebra/i, "assistant"],
  [/security/i, "security-qa"],
  [/infra/i, "infra"],
];

function inferExpert(name: string, cwd: string): string {
  const hay = `${name} ${cwd}`;
  for (const [rx, label] of EXPERT_HINTS) {
    if (rx.test(hay)) return label;
  }
  return "general-ops";
}

function normalizeState(raw: unknown, fallback: MissionAgentState = "QUEUED"): MissionAgentState {
  if (typeof raw === "string" && VALID_STATES.has(raw as MissionAgentState)) {
    return raw as MissionAgentState;
  }
  return fallback;
}

function readHookStates(stateDir = process.env.MISSION_CONTROL_STATE_DIR || DEFAULT_AGENT_STATE_DIR): Map<string, RawHookRecord> {
  const map = new Map<string, RawHookRecord>();
  if (!existsSync(stateDir)) return map;
  try {
    for (const file of readdirSync(stateDir)) {
      if (!file.endsWith(".json") || file.startsWith(".")) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(stateDir, file), "utf8")) as RawHookRecord;
        if (parsed && typeof parsed.pane_id === "string" && parsed.pane_id) {
          map.set(parsed.pane_id, parsed);
        }
      } catch {
        // ignore malformed or mid-write file
      }
    }
  } catch {
    // ignore dir read errors
  }
  return map;
}

function readLiveAuthHolds(nowSec: number): MissionAuthHoldItem[] {
  const dir = authHoldStateDir();
  if (!existsSync(dir)) return [];
  const items: MissionAuthHoldItem[] = [];
  try {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".json") || file.startsWith(".")) continue;
      try {
        const rec = JSON.parse(readFileSync(join(dir, file), "utf8")) as AuthHoldSessionRecord;
        if (!rec || typeof rec.session_id !== "string") continue;
        if (rec.state !== "AUTH_HOLD" && rec.state !== "HUMAN_ACTIVE") continue;
        if (typeof rec.expires_at === "number" && rec.expires_at <= nowSec) continue;
        items.push({
          sessionId: rec.session_id,
          service: rec.service || "Auth Gate",
          reason: rec.reason || "Human login / 2FA verification required",
          novncPath: rec.novnc_path || `/auth-hold/${rec.session_id}/vnc_lite.html`,
          priority: rec.priority === "batch" ? "batch" : "now",
          openedAt: typeof rec.opened_at === "number" ? rec.opened_at : rec.updated_at ?? nowSec,
          expiresAt: rec.expires_at,
        });
      } catch {
        // ignore bad record
      }
    }
  } catch {
    // ignore
  }
  return items.sort((a, b) => (a.openedAt ?? 0) - (b.openedAt ?? 0));
}

function projectKeyMatches(projectName: string, agent: MissionAgentItem): boolean {
  const p = projectName.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!p) return false;
  const hay = `${agent.project} ${agent.name} ${agent.cwd}`.toLowerCase().replace(/[^a-z0-9]/g, "");
  return hay.includes(p);
}

export async function readMissionControl(panes: readonly HerdrPane[] = []): Promise<MissionControlPayload> {
  const nowSec = Date.now() / 1000;
  const [execState, hooks, authHolds] = await Promise.all([
    readExecutiveState(),
    Promise.resolve(readHookStates()),
    Promise.resolve(readLiveAuthHolds(nowSec)),
  ]);

  const agents: MissionAgentItem[] = [];
  const seenPanes = new Set<string>();

  for (const pane of panes) {
    if (!pane.agent && !hooks.has(pane.pane_id)) continue;
    seenPanes.add(pane.pane_id);
    const hook = hooks.get(pane.pane_id);
    const hookUpd = typeof hook?.updated_at === "number" && Number.isFinite(hook.updated_at) ? hook.updated_at : null;
    const hookFresh = hookUpd !== null && nowSec - hookUpd <= 7200;

    const herdrFallback: MissionAgentState =
      pane.agent_status === "working"
        ? "WORKING"
        : pane.agent_status === "blocked"
          ? "WAITING_USER"
          : pane.agent_status === "done"
            ? "DONE"
            : "QUEUED";

    const state = hookFresh ? normalizeState(hook?.state, herdrFallback) : herdrFallback;
    const staleSec = hookUpd !== null ? Math.max(0, Math.round(nowSec - hookUpd)) : null;
    const rawTicker = hookFresh && typeof hook?.ticker === "string" && hook.ticker.trim() ? hook.ticker.trim() : "";
    const ticker =
      state === "WORKING" && staleSec !== null && staleSec > STALE_SILENT_SEC
        ? `Silent ${Math.floor(staleSec / 60)}m — checking`
        : rawTicker || (state === "WORKING" ? "Executing active task" : state === "WAITING_USER" ? "Waiting on user decision" : state === "DONE" ? "Turn complete — ready" : "Standby — queued");

    const paneCwd = typeof pane.cwd === "string" ? pane.cwd : "";
    const paneLabel = typeof pane.title === "string" && pane.title.trim() ? pane.title.trim() : "";
    const project =
      (hookFresh && typeof hook?.project === "string" && hook.project.trim()) ||
      paneLabel ||
      paneCwd.split("/").filter(Boolean).pop() ||
      pane.pane_id;

    agents.push({
      paneId: pane.pane_id,
      name: paneLabel || project,
      project,
      cwd: paneCwd || (typeof hook?.cwd === "string" ? hook.cwd : ""),
      state,
      ticker,
      toolName: hookFresh && typeof hook?.tool_name === "string" ? hook.tool_name : "",
      needsHuman: state === "WAITING_USER" || Boolean(hookFresh && hook?.needs_human),
      question: hookFresh && typeof hook?.question === "string" ? hook.question : null,
      options: hookFresh && Array.isArray(hook?.options) ? hook.options.filter((x): x is string => typeof x === "string").slice(0, 3) : [],
      waitingSince:
        hookFresh && typeof hook?.waiting_since === "number" && Number.isFinite(hook.waiting_since)
          ? hook.waiting_since
          : state === "WAITING_USER"
            ? hookUpd ?? nowSec
            : null,
      progressDone: hookFresh && typeof hook?.progress_done === "number" ? hook.progress_done : null,
      progressTotal: hookFresh && typeof hook?.progress_total === "number" ? hook.progress_total : null,
      updatedAt: hookUpd,
      staleSeconds: staleSec,
    });
  }

  // Include fresh hook files for panes not in snapshot (e.g. if snapshot not passed)
  for (const [paneId, hook] of hooks.entries()) {
    if (seenPanes.has(paneId)) continue;
    const hookUpd = typeof hook.updated_at === "number" && Number.isFinite(hook.updated_at) ? hook.updated_at : null;
    if (hookUpd === null || nowSec - hookUpd > 3600) continue;
    const state = normalizeState(hook.state, "WORKING");
    const staleSec = Math.max(0, Math.round(nowSec - hookUpd));
    const project = typeof hook.project === "string" && hook.project.trim() ? hook.project.trim() : paneId;
    agents.push({
      paneId,
      name: project,
      project,
      cwd: typeof hook.cwd === "string" ? hook.cwd : "",
      state,
      ticker:
        state === "WORKING" && staleSec > STALE_SILENT_SEC
          ? `Silent ${Math.floor(staleSec / 60)}m — checking`
          : (typeof hook.ticker === "string" && hook.ticker.trim()) || "Active session",
      toolName: typeof hook.tool_name === "string" ? hook.tool_name : "",
      needsHuman: state === "WAITING_USER" || Boolean(hook.needs_human),
      question: typeof hook.question === "string" ? hook.question : null,
      options: Array.isArray(hook.options) ? hook.options.filter((x): x is string => typeof x === "string").slice(0, 3) : [],
      waitingSince: typeof hook.waiting_since === "number" ? hook.waiting_since : state === "WAITING_USER" ? hookUpd : null,
      progressDone: typeof hook.progress_done === "number" ? hook.progress_done : null,
      progressTotal: typeof hook.progress_total === "number" ? hook.progress_total : null,
      updatedAt: hookUpd,
      staleSeconds: staleSec,
    });
  }

  // Build WAITING ON USER rail (auth holds + WAITING_USER agents)
  const waitingRail: MissionWaitingItem[] = [];
  for (const a of agents) {
    if (!a.needsHuman && a.state !== "WAITING_USER") continue;
    waitingRail.push({
      id: `agent:${a.paneId}`,
      kind: "agent",
      title: a.project || a.name,
      question: a.question || a.ticker || "Agent waiting on your decision",
      waitingSeconds: a.waitingSince ? Math.max(0, Math.round(nowSec - a.waitingSince)) : 0,
      paneId: a.paneId,
      options: a.options,
      novncPath: null,
      badge: null,
    });
  }
  for (const h of authHolds) {
    waitingRail.push({
      id: `auth:${h.sessionId}`,
      kind: "auth_hold",
      title: h.service,
      question: h.reason,
      waitingSeconds: h.openedAt ? Math.max(0, Math.round(nowSec - h.openedAt)) : 0,
      paneId: null,
      options: [],
      novncPath: h.novncPath,
      badge: "AUTH_HOLD",
    });
  }
  waitingRail.sort((a, b) => b.waitingSeconds - a.waitingSeconds);

  // Build Mission Cards: primary projects from executive-state + active agents not already mapped
  const missions: MissionCardItem[] = [];
  const usedPanes = new Set<string>();
  const execProjects = execState.business_milestones?.projects ?? [];

  for (const proj of execProjects) {
    const matched = agents.filter((a) => projectKeyMatches(proj.name || proj.key, a));
    // Pick highest-priority matched agent: WAITING_USER > BLOCKED_ERROR > WORKING > QUEUED > DONE
    const prio: Record<MissionAgentState, number> = { WAITING_USER: 4, BLOCKED_ERROR: 3, WORKING: 2, QUEUED: 1, DONE: 0 };
    matched.sort((a, b) => prio[b.state] - prio[a.state]);
    const lead = matched[0];
    if (lead) usedPanes.add(lead.paneId);

    // Only live agents (or live AUTH_HOLDs) should trigger amber WAITING_USER;
    // Linear backlog tickets with no live blocked pane stay calm QUEUED.
    const state: MissionAgentState = lead
      ? lead.state
      : proj.agents_working && proj.agents_working > 0
        ? "WORKING"
        : "QUEUED";

    const milestoneLabel =
      proj.milestones_done !== null && proj.milestones_total !== null && proj.milestones_total > 0
        ? `Milestone ${proj.milestones_done}/${proj.milestones_total}`
        : lead?.progressDone !== null && lead?.progressTotal
          ? `Step ${lead.progressDone}/${lead.progressTotal}`
          : proj.top_blocker || "Active roadmap";

    const ticker = lead
      ? lead.ticker
      : proj.top_blocker
        ? `Linear: ${proj.top_blocker}`
        : proj.waiting_for_founder && proj.waiting_for_founder > 0
          ? `Linear backlog: ${proj.waiting_for_founder} item(s)`
          : "Standby — awaiting trigger";

    missions.push({
      id: `proj:${proj.key}`,
      name: proj.name || proj.key,
      expert: inferExpert(proj.name || proj.key, lead?.cwd || ""),
      state,
      ticker,
      progressPct: typeof proj.progress_pct === "number" ? proj.progress_pct : lead?.progressDone !== null && lead?.progressTotal ? Math.round((lead.progressDone / lead.progressTotal) * 100) : null,
      milestoneLabel,
      paneId: lead?.paneId ?? null,
      waitingSeconds: lead?.waitingSince ? Math.max(0, Math.round(nowSec - lead.waitingSince)) : null,
      staleSilent: Boolean(lead && lead.state === "WORKING" && lead.staleSeconds !== null && lead.staleSeconds > STALE_SILENT_SEC),
      updatedAt: lead?.updatedAt ?? null,
    });
  }

  // Add active/waiting workspace agents that aren't in executive-state projects (up to 9 total cards)
  const extraAgents = agents
    .filter((a) => !usedPanes.has(a.paneId) && (a.state === "WORKING" || a.state === "WAITING_USER" || a.state === "BLOCKED_ERROR"))
    .slice(0, Math.max(0, 9 - missions.length));

  for (const a of extraAgents) {
    const pct = a.progressDone !== null && a.progressTotal && a.progressTotal > 0 ? Math.round((a.progressDone / a.progressTotal) * 100) : null;
    missions.push({
      id: `pane:${a.paneId}`,
      name: a.project || a.name,
      expert: inferExpert(a.name, a.cwd),
      state: a.state,
      ticker: a.ticker,
      progressPct: pct,
      milestoneLabel: a.progressDone !== null && a.progressTotal ? `Step ${a.progressDone}/${a.progressTotal}` : a.paneId,
      paneId: a.paneId,
      waitingSeconds: a.waitingSince ? Math.max(0, Math.round(nowSec - a.waitingSince)) : null,
      staleSilent: Boolean(a.state === "WORKING" && a.staleSeconds !== null && a.staleSeconds > STALE_SILENT_SEC),
      updatedAt: a.updatedAt,
    });
  }

  const counts = {
    working: agents.filter((a) => a.state === "WORKING").length,
    waiting: waitingRail.length,
    blocked: agents.filter((a) => a.state === "BLOCKED_ERROR").length,
    queued: agents.filter((a) => a.state === "QUEUED").length,
    done: agents.filter((a) => a.state === "DONE").length,
    total: agents.length,
  };

  const res = execState.ops_health?.resources;
  const gpuDown = execState.ops_health?.status_alerts?.gpu_down;
  const saStale = execState.ops_health?.status_alerts?.stale;
  const sparksTotal = Array.isArray(gpuDown) && !saStale ? 2 : null;
  const sparksOnline = sparksTotal !== null ? Math.max(0, sparksTotal - gpuDown.length) : null;

  return {
    generatedAt: nowSec,
    counts,
    waitingRail,
    missions,
    agents,
    authHolds,
    telemetry: {
      ramPct: typeof res?.ram_used_pct === "number" ? Math.round(res.ram_used_pct) : null,
      swapPct: typeof res?.swap_used_pct === "number" ? Math.round(res.swap_used_pct) : null,
      diskPct: typeof res?.disk_root_pct === "number" ? Math.round(res.disk_root_pct) : null,
      sparksOnline,
      sparksTotal,
      commsDraftsReady: typeof execState.evening_digest?.counts?.drafts_ready === "number" ? execState.evening_digest.counts.drafts_ready : 0,
      execStatus: execState.status,
    },
  };
}

export async function sendMissionControlReply(paneId: string, text: string): Promise<void> {
  const cleanPane = paneId.trim();
  const cleanText = text.replace(/[\r\n]+/g, " ").trim();
  if (!cleanPane || !cleanText) {
    throw new Error("paneId and text are required");
  }
  await paneSendText(cleanPane, cleanText);
  await paneSendKeys(cleanPane, ["Enter"]);
}
