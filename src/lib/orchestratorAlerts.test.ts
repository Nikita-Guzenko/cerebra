import { describe, expect, it } from "bun:test";
import type { HerdrPane } from "../../shared/protocol.ts";
import { DEFAULT_ALERTS } from "../../shared/notify-policy.ts";
import { chimeKindForTransition, isOrchestratorName, isOrchestratorPane } from "./orchestratorAlerts.ts";

function makePane(overrides: Partial<HerdrPane> = {}): HerdrPane {
  return {
    pane_id: "w1:p1",
    workspace_id: "w1",
    tab_id: "w1:t1",
    terminal_id: "term1",
    revision: 1,
    focused: false,
    agent_status: "working",
    ...overrides,
  };
}

describe("isOrchestratorName", () => {
  it("matches master-orchestrator and *-orchestrator names", () => {
    expect(isOrchestratorName("master-orchestrator")).toBe(true);
    expect(isOrchestratorName("master-orchestrator-2")).toBe(true);
    expect(isOrchestratorName("seo-orchestrator")).toBe(true);
    expect(isOrchestratorName("delta-orchestrator")).toBe(true);
    expect(isOrchestratorName("HQ · master-orchestrator")).toBe(true);
  });

  it("ignores non-orchestrator names", () => {
    expect(isOrchestratorName("worker-1")).toBe(false);
    expect(isOrchestratorName("claude")).toBe(false);
    expect(isOrchestratorName("")).toBe(false);
    expect(isOrchestratorName(null)).toBe(false);
    expect(isOrchestratorName(undefined)).toBe(false);
  });
});

describe("isOrchestratorPane", () => {
  it("detects orchestrator via pane, tab, or agent name", () => {
    const pane = makePane();
    expect(isOrchestratorPane({ snapshot: null }, pane)).toBe(false);
    expect(isOrchestratorPane({ snapshot: null }, makePane({ label: "seo-orchestrator" }))).toBe(true);
    expect(
      isOrchestratorPane(
        {
          snapshot: {
            panes: [pane],
            tabs: [{ tab_id: "w1:t1", workspace_id: "w1", label: "master-orchestrator", number: 1, focused: false, pane_count: 1, agent_status: "working" }],
            workspaces: [],
            agents: [],
            layouts: [],
            protocol: 1,
            version: "1",
          },
        },
        pane,
      ),
    ).toBe(true);
  });
});

describe("chimeKindForTransition", () => {
  const orchPane = makePane({ label: "seo-orchestrator" });
  const workerPane = makePane({ label: "worker-1" });
  const machine = { snapshot: null };

  it("returns done (single bell) and blocked (double bell) for unmuted orchestrators regardless of turn length or visibility", () => {
    expect(
      chimeKindForTransition({
        machine,
        pane: orchPane,
        previous: "working",
        next: "done",
        muted: false,
        alertSound: true,
        alertsOn: false,
        alerts: DEFAULT_ALERTS,
        worked: 5_000,
        isWatched: true,
        isVisibleInFront: true,
      }),
    ).toBe("done");

    expect(
      chimeKindForTransition({
        machine,
        pane: orchPane,
        previous: "working",
        next: "blocked",
        muted: false,
        alertSound: true,
        alertsOn: false,
        alerts: DEFAULT_ALERTS,
        worked: 5_000,
        isWatched: true,
        isVisibleInFront: true,
      }),
    ).toBe("blocked");
  });

  it("chimes for the currently watched unmuted agent even if not named orchestrator", () => {
    expect(
      chimeKindForTransition({
        machine,
        pane: workerPane,
        previous: "working",
        next: "done",
        muted: false,
        alertSound: true,
        alertsOn: true,
        alerts: DEFAULT_ALERTS,
        worked: 2_000,
        isWatched: true,
        isVisibleInFront: true,
      }),
    ).toBe("done");
  });

  it("respects the per-agent muted flag and the Sound Bell toggle", () => {
    expect(
      chimeKindForTransition({
        machine,
        pane: orchPane,
        previous: "working",
        next: "blocked",
        muted: true,
        alertSound: true,
        alertsOn: true,
        alerts: DEFAULT_ALERTS,
        worked: 10_000,
        isWatched: true,
        isVisibleInFront: true,
      }),
    ).toBeNull();

    expect(
      chimeKindForTransition({
        machine,
        pane: orchPane,
        previous: "working",
        next: "done",
        muted: false,
        alertSound: false,
        alertsOn: true,
        alerts: DEFAULT_ALERTS,
        worked: 10_000,
        isWatched: true,
        isVisibleInFront: true,
      }),
    ).toBeNull();
  });

  it("ignores non-notifiable transitions like idle -> working", () => {
    expect(
      chimeKindForTransition({
        machine,
        pane: orchPane,
        previous: "idle",
        next: "working",
        muted: false,
        alertSound: true,
        alertsOn: true,
        alerts: DEFAULT_ALERTS,
        worked: null,
        isWatched: true,
        isVisibleInFront: true,
      }),
    ).toBeNull();
  });
});
