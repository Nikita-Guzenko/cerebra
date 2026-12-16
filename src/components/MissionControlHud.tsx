import { Activity } from "lucide-react";
import { memo, useCallback, useEffect, useState } from "react";
import type { MissionAgentState, MissionCardItem, MissionControlPayload, MissionWaitingItem } from "../../shared/mission-control.ts";
import "./MissionControlHud.css";

function formatWaitAge(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

function stateClass(state: MissionAgentState): string {
  switch (state) {
    case "WORKING": return "is-working";
    case "WAITING_USER": return "is-waiting";
    case "BLOCKED_ERROR": return "is-blocked";
    case "DONE": return "is-done";
    default: return "is-queued";
  }
}

function stateBadgeClass(state: MissionAgentState): string {
  switch (state) {
    case "WORKING": return "badge badge-working";
    case "WAITING_USER": return "badge mc-badge-notice";
    case "BLOCKED_ERROR": return "badge badge-blocked";
    case "DONE": return "badge badge-done";
    default: return "badge badge-idle";
  }
}

function stateLabel(state: MissionAgentState): string {
  switch (state) {
    case "WORKING": return "Working";
    case "WAITING_USER": return "Waiting";
    case "BLOCKED_ERROR": return "Blocked";
    case "DONE": return "Done";
    default: return "Queued";
  }
}

function ProgressBar({ pct, state }: { pct: number | null; state: MissionAgentState }) {
  const clamped = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  return (
    <div
      className="mc-bar-track"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
    >
      <div className={`mc-bar-fill ${stateClass(state)}`} style={{ width: `${clamped}%` }} />
    </div>
  );
}

export function useMissionControlData(active: boolean) {
  const [data, setData] = useState<MissionControlPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/mission-control", { credentials: "same-origin", cache: "no-store" });
      if (!res.ok) {
        setError(`HTTP ${res.status}`);
        return;
      }
      const json = (await res.json()) as MissionControlPayload;
      setData(json);
      setError(null);
    } catch {
      setError("Telemetry link offline");
    }
  }, []);

  useEffect(() => {
    if (!active || typeof EventSource === "undefined") {
      void refresh();
      const id = window.setInterval(() => { void refresh(); }, 30_000);
      return () => window.clearInterval(id);
    }

    let fallbackId: number | null = null;
    const source = new EventSource("/api/mission-control/stream", { withCredentials: true });
    source.onmessage = (event) => {
      try {
        const json = JSON.parse(event.data) as MissionControlPayload;
        setData(json);
        setError(null);
        if (fallbackId !== null) {
          window.clearInterval(fallbackId);
          fallbackId = null;
        }
      } catch {
        // ignore malformed SSE frame
      }
    };
    source.onerror = () => {
      if (fallbackId === null) {
        void refresh();
        fallbackId = window.setInterval(() => { void refresh(); }, 10_000);
      }
    };
    return () => {
      source.close();
      if (fallbackId !== null) window.clearInterval(fallbackId);
    };
  }, [active, refresh]);

  return { data, error, refresh };
}

export function useMissionControlKeys(open: boolean, setOpen: (v: boolean) => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof Element ? event.target : null;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.code === "KeyM") {
        if (target?.closest(".xterm")) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(!open);
      } else if (open && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, setOpen]);
}

export function MissionControlToggle({
  open,
  data,
  onToggle,
}: {
  open: boolean;
  data: MissionControlPayload | null;
  onToggle: () => void;
}) {
  const working = data?.counts.working ?? 0;
  const waiting = data?.counts.waiting ?? 0;
  const label = `Mission Control · ${working} working${waiting > 0 ? ` · ${waiting} waiting` : ""} (Ctrl+M)`;
  return (
    <button
      type="button"
      className={`icon-button mc-toggle${waiting > 0 ? " has-waiting" : ""}`}
      aria-expanded={open}
      aria-label={label}
      title={label}
      onClick={onToggle}
    >
      <Activity aria-hidden="true" />
      {(waiting > 0 || working > 0) && <span className="mc-toggle-dot" aria-hidden="true" />}
    </button>
  );
}

function WaitingCard({
  item,
  busyId,
  onReply,
  onFocusPane,
}: {
  item: MissionWaitingItem;
  busyId: string | null;
  onReply: (item: MissionWaitingItem, text: string) => void;
  onFocusPane: (paneId: string) => void;
}) {
  const isBusy = busyId === item.id;
  return (
    <div className="mc-wait-card">
      <div className="mc-wait-info">
        <div className="mc-wait-card-top">
          <span className="mc-wait-card-name">{item.title}</span>
          <span className="mc-wait-age">{formatWaitAge(item.waitingSeconds)}</span>
          {item.badge && <span className="badge mc-badge-notice">{item.badge}</span>}
        </div>
        <p className="mc-wait-question" title={item.question}>{item.question}</p>
      </div>
      <div className="mc-wait-actions">
        {item.kind === "auth_hold" && item.novncPath ? (
          <a className="btn btn-primary" href={item.novncPath} target="_blank" rel="noreferrer">
            Open Live Auth
          </a>
        ) : (
          <>
            {item.options.slice(0, 2).map((opt, i) => (
              <button
                key={opt}
                type="button"
                disabled={isBusy}
                className={i === 0 ? "btn btn-primary" : "btn"}
                onClick={() => onReply(item, opt)}
              >
                {opt}
              </button>
            ))}
            {item.paneId && (
              <button type="button" className="btn" onClick={() => onFocusPane(item.paneId!)}>
                Open Tab
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function MissionCard({
  mission,
  onFocusPane,
}: {
  mission: MissionCardItem;
  onFocusPane: (paneId: string) => void;
}) {
  const cls = stateClass(mission.state);
  const tickerCls = mission.staleSilent ? "is-stale" : cls;
  const clickable = Boolean(mission.paneId);
  return (
    <article
      className={`mc-card ${cls}${clickable ? " is-clickable" : ""}`}
      onClick={clickable ? () => onFocusPane(mission.paneId!) : undefined}
    >
      <div className="mc-card-head">
        <div className="mc-card-title-wrap">
          <h3 className="mc-card-title">{mission.name}</h3>
          <p className="mc-card-expert">Owner: <span>{mission.expert}</span></p>
        </div>
        <span className={stateBadgeClass(mission.state)}>
          {stateLabel(mission.state)}
        </span>
      </div>

      <div className={`mc-ticker ${tickerCls}`} title={mission.ticker}>
        <span className="mc-ticker-dot" aria-hidden="true" />
        <span className="mc-ticker-text">{mission.ticker}</span>
      </div>

      <div className="mc-progress-block">
        <div className="mc-progress-meta">
          <span className="mc-pct">{mission.progressPct !== null ? `${mission.progressPct.toFixed(1)}%` : "—"}</span>
          <span className="mc-milestone">{mission.milestoneLabel}</span>
        </div>
        <ProgressBar pct={mission.progressPct} state={mission.state} />
      </div>
    </article>
  );
}

export const MissionControlHud = memo(function MissionControlHud({
  open,
  data,
  error,
  onClose,
  onFocusPane,
  onOpenComms,
  onRefresh,
}: {
  open: boolean;
  data: MissionControlPayload | null;
  error: string | null;
  onClose: () => void;
  onFocusPane: (paneId: string) => void;
  onOpenComms: () => void;
  onRefresh: () => Promise<void>;
}) {
  const [clock, setClock] = useState(() => new Date().toISOString().slice(11, 19));
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setClock(new Date().toISOString().slice(11, 19)), 1000);
    return () => window.clearInterval(id);
  }, [open]);

  const handleReply = useCallback(async (item: MissionWaitingItem, text: string) => {
    if (!item.paneId) return;
    setBusyId(item.id);
    try {
      await fetch("/api/mission-control/reply", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paneId: item.paneId, text }),
      });
      await onRefresh();
    } finally {
      setBusyId(null);
    }
  }, [onRefresh]);

  if (!open) return null;

  const counts = data?.counts ?? { working: 0, waiting: 0, blocked: 0, queued: 0, done: 0, total: 0 };
  const waitingRail = data?.waitingRail ?? [];
  const missions = data?.missions ?? [];
  const tel = data?.telemetry;
  const avgWaitSec = waitingRail.length > 0
    ? Math.round(waitingRail.reduce((s, w) => s + w.waitingSeconds, 0) / waitingRail.length)
    : 0;

  return (
    <div className="mc-overlay" role="dialog" aria-modal="true" aria-label="Mission Control">
      <div className="mc-shell">
        <header className="mc-header">
          <div className="mc-header-left">
            <div className="mc-title-group">
              <h1 className="mc-title">Mission Control</h1>
              <span className={error ? "pill pill-offline" : "pill"}>
                {error ? "Degraded" : "Live"}
              </span>
            </div>
            <div className="mc-subtitle">
              <span>{missions.length} missions</span>
              <span className="mc-sep">·</span>
              <span className="mc-tone-working">{counts.working} working</span>
              <span className="mc-sep">·</span>
              <span className={counts.waiting > 0 ? "mc-tone-waiting" : "mc-tone-dim"}>
                {counts.waiting} waiting
              </span>
              <span className="mc-sep">·</span>
              <span>{counts.queued + counts.done} standby</span>
            </div>
          </div>

          <div className="mc-header-right">
            <span className="pill">UTC {clock}</span>
            <button type="button" className="btn" onClick={onClose}>
              Terminals <kbd className="kbd">Esc</kbd>
            </button>
          </div>
        </header>

        <section
          aria-label="Waiting on Nikita"
          className={`mc-wait-rail${waitingRail.length === 0 ? " is-clear" : ""}`}
        >
          <div className="mc-wait-head">
            <div className="mc-wait-title-group">
              <h2 className="mc-wait-title">
                {waitingRail.length > 0
                  ? `Waiting on Nikita (${waitingRail.length})`
                  : "Human gates clear"}
              </h2>
              {waitingRail.length > 0 && <span className="badge mc-badge-notice">Action required</span>}
            </div>
            {waitingRail.length > 0 ? (
              <span className="mc-wait-avg">
                Avg wait <strong className="mc-tone-waiting">{formatWaitAge(avgWaitSec)}</strong>
              </span>
            ) : (
              <span className="mc-wait-avg">0 pending</span>
            )}
          </div>

          {waitingRail.length > 0 && (
            <div className="mc-wait-grid">
              {waitingRail.map((item) => (
                <WaitingCard
                  key={item.id}
                  item={item}
                  busyId={busyId}
                  onReply={(w, text) => { void handleReply(w, text); }}
                  onFocusPane={(paneId) => {
                    onFocusPane(paneId);
                    onClose();
                  }}
                />
              ))}
            </div>
          )}
        </section>

        <main className="mc-grid">
          {missions.map((m) => (
            <MissionCard
              key={m.id}
              mission={m}
              onFocusPane={(paneId) => {
                onFocusPane(paneId);
                onClose();
              }}
            />
          ))}
        </main>

        <footer className="mc-footer">
          <div className="mc-footer-metrics">
            <div className="mc-metric">
              <span>RAM</span>
              <strong>{tel?.ramPct !== null && tel?.ramPct !== undefined ? `${tel.ramPct}%` : "—"}</strong>
            </div>
            <span className="mc-sep">·</span>
            <div className="mc-metric">
              <span>Swap</span>
              <strong className={tel?.swapPct && tel.swapPct >= 80 ? "mc-tone-waiting" : undefined}>
                {tel?.swapPct !== null && tel?.swapPct !== undefined ? `${tel.swapPct}%` : "—"}
              </strong>
            </div>
            <span className="mc-sep">·</span>
            <div className="mc-metric">
              <span>Sparks</span>
              <strong className={tel?.sparksOnline === tel?.sparksTotal && tel?.sparksTotal ? "mc-tone-working" : "mc-tone-waiting"}>
                {tel?.sparksOnline !== null && tel?.sparksTotal !== null && tel?.sparksOnline !== undefined
                  ? `${tel.sparksOnline}/${tel.sparksTotal} online`
                  : "—"}
              </strong>
            </div>
          </div>

          <button
            type="button"
            className="btn"
            onClick={() => {
              onClose();
              onOpenComms();
            }}
          >
            Comms Inbox ({tel?.commsDraftsReady ?? 0})
          </button>
        </footer>
      </div>
    </div>
  );
});
