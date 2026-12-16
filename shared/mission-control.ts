export type MissionAgentState = "WORKING" | "WAITING_USER" | "BLOCKED_ERROR" | "QUEUED" | "DONE";

export interface MissionAgentItem {
  paneId: string;
  name: string;
  project: string;
  cwd: string;
  state: MissionAgentState;
  ticker: string;
  toolName: string;
  needsHuman: boolean;
  question: string | null;
  options: string[];
  waitingSince: number | null;
  progressDone: number | null;
  progressTotal: number | null;
  updatedAt: number | null;
  staleSeconds: number | null;
}

export interface MissionAuthHoldItem {
  sessionId: string;
  service: string;
  reason: string;
  novncPath: string | null;
  priority: "now" | "batch";
  openedAt: number | null;
  expiresAt: number;
}

export interface MissionWaitingItem {
  id: string;
  kind: "agent" | "auth_hold";
  title: string;
  question: string;
  waitingSeconds: number;
  paneId: string | null;
  options: string[];
  novncPath: string | null;
  badge: string | null;
}

export interface MissionCardItem {
  id: string;
  name: string;
  expert: string;
  state: MissionAgentState;
  ticker: string;
  progressPct: number | null;
  milestoneLabel: string;
  paneId: string | null;
  waitingSeconds: number | null;
  staleSilent: boolean;
  updatedAt: number | null;
}

export interface MissionTelemetryStrip {
  ramPct: number | null;
  swapPct: number | null;
  diskPct: number | null;
  sparksOnline: number | null;
  sparksTotal: number | null;
  commsDraftsReady: number;
  execStatus: "ok" | "warn" | "down" | "unknown";
}

export interface MissionControlPayload {
  generatedAt: number;
  counts: {
    working: number;
    waiting: number;
    blocked: number;
    queued: number;
    done: number;
    total: number;
  };
  waitingRail: MissionWaitingItem[];
  missions: MissionCardItem[];
  agents: MissionAgentItem[];
  authHolds: MissionAuthHoldItem[];
  telemetry: MissionTelemetryStrip;
}
