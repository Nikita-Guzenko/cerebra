import type { Machine } from "../../shared/machines.ts";
import type { AgentStatus, HerdrPane } from "../../shared/protocol.ts";
import type { AlertPrefs } from "../../shared/notify-policy.ts";
import type { AlertSoundKind } from "./alertSound.ts";
import { dropletAllows } from "./droplet.ts";
import { shouldNotifyStatus } from "./notifications.ts";

const ORCHESTRATOR_TOKEN_RE = /^(?:master-orchestrator(?:-[a-z0-9_-]*)?|[a-z0-9_-]+-orchestrator)$/i;

/**
 * True when a label/title/agent name identifies an orchestrator
 * (`master-orchestrator` or `*-orchestrator`).
 */
export function isOrchestratorName(name: string | null | undefined): boolean {
  const trimmed = name?.trim();
  if (!trimmed) return false;
  if (ORCHESTRATOR_TOKEN_RE.test(trimmed)) return true;
  return trimmed.split(/[\s·/:()[\]]+/).some((part) => ORCHESTRATOR_TOKEN_RE.test(part));
}

/** True when the pane itself, its tab, or its agent entry is named as an orchestrator. */
export function isOrchestratorPane(machine: Pick<Machine, "snapshot">, pane: HerdrPane): boolean {
  const tab = machine.snapshot?.tabs.find((t) => t.tab_id === pane.tab_id);
  const agent = machine.snapshot?.agents.find((a) => a.pane_id === pane.pane_id);
  const candidates = [
    pane.label,
    pane.display_agent,
    pane.agent,
    pane.terminal_title_stripped,
    pane.terminal_title,
    pane.title,
    tab?.label,
    agent?.name,
    agent?.display_agent,
    agent?.title,
  ];
  return candidates.some((candidate) => isOrchestratorName(candidate));
}

export interface ChimeDecisionParams {
  machine: Pick<Machine, "snapshot">;
  pane: HerdrPane;
  previous: AgentStatus | undefined;
  next: AgentStatus;
  muted: boolean;
  alertSound: boolean;
  alertsOn: boolean;
  alerts: AlertPrefs;
  worked: number | null;
  isWatched: boolean;
  isVisibleInFront: boolean;
}

/**
 * Returns the bell chime kind to play for a pane status transition, or `null` when silent.
 * - Muted panes and disabled `alertSound` never chime.
 * - Unmuted orchestrators (`master-orchestrator` / `*-orchestrator`) and the currently
 *   watched pane always chime on `blocked` (double bell) or `done` (single bell).
 * - Other background panes follow the device's `alerts` preferences when not open in front.
 */
export function chimeKindForTransition({
  machine,
  pane,
  previous,
  next,
  muted,
  alertSound,
  alertsOn,
  alerts,
  worked,
  isWatched,
  isVisibleInFront,
}: ChimeDecisionParams): AlertSoundKind | null {
  if (muted || !alertSound || !shouldNotifyStatus(previous, next)) return null;
  const kind: AlertSoundKind = next === "blocked" ? "blocked" : "done";
  if (isOrchestratorPane(machine, pane) || isWatched) return kind;
  if (!alertsOn || isVisibleInFront) return null;
  return dropletAllows(alerts, next, worked) ? kind : null;
}
