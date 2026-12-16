import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AlertTriangle, Mic, MicOff, Phone, PhoneCall, PhoneOff, RotateCcw, SlidersHorizontal, Square } from "lucide-react";
import { useCodexLiveVoice, type CodexLiveVoiceDeps } from "../lib/useCodexLiveVoice.ts";
import { useElevenHqVoice } from "../lib/useElevenHqVoice.ts";
import {
  useLiveKitVoice,
  type LiveKitVoiceDeps,
  type LiveKitVoiceStatus,
  type VoicePhase,
  type VoiceToolCallInfo,
} from "../lib/useLiveKitVoice.ts";
import { VoiceSetupWizard } from "./VoiceSetupWizard.tsx";
import "./CallAgent.css";

export type VoiceEngineKind = "eleven-hq" | "codex-live" | "spark-livekit";
const VOICE_ENGINE_STORAGE_KEY = "ovis:voice-engine:v2";

function readInitialVoiceEngine(explicitEngine?: VoiceEngineKind, hasLiveKitDeps?: boolean): VoiceEngineKind {
  if (explicitEngine) return explicitEngine;
  if (hasLiveKitDeps) return "spark-livekit";
  try {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem(VOICE_ENGINE_STORAGE_KEY) : null;
    if (saved === "eleven-hq" || saved === "codex-live" || saved === "spark-livekit") return saved;
  } catch {
    // Ignore storage read errors
  }
  return "eleven-hq";
}

export interface CallAgentProps {
  paneId?: string | null;
  connected: boolean;
  deps?: LiveKitVoiceDeps;
}

export function CallAgentButton({
  active,
  connecting = false,
  onClick,
  disabled,
}: {
  active: boolean;
  connecting?: boolean;
  onClick: () => void;
  disabled: boolean;
}) {
  const label = active ? "End voice call" : "Call agent (live voice)";
  return (
    <span className="call-agent-wrap">
      <button
        type="button"
        className="call-agent-button"
        data-active={active ? "true" : undefined}
        data-connecting={connecting ? "true" : undefined}
        aria-pressed={active}
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={onClick}
      >
        {active ? <PhoneCall aria-hidden="true" /> : <Phone aria-hidden="true" />}
      </button>
    </span>
  );
}

function formatToolCallLabel(toolCall: VoiceToolCallInfo | null): string {
  if (!toolCall) return "Thinking…";
  switch (toolCall.name) {
    case "get_fleet_brief":
      return "Checking fleet brief…";
    case "read_tab":
      return "Reading tab…";
    case "ask_hq":
      return "Sending to HQ…";
    case "getPortfolioSnapshot":
      return "Checking portfolio…";
    case "listPanes":
      return "Listing sessions…";
    case "getPaneContext":
      return "Reading session…";
    case "sendMessageToSession":
      return "Running command…";
    case "spawnProjectSession":
      return "Opening session…";
    case "managePane":
      return "Managing session…";
    case "manageTasks":
      return "Updating tasks…";
    case "switchActivePane":
      return "Switching pane…";
    case "processPermissionRequest":
      return "Applying permission…";
    case "skip_turn":
      return "Thinking…";
    default:
      return `Running ${toolCall.name}…`;
  }
}

export interface CallAgentBannerProps {
  status: LiveKitVoiceStatus;
  phase: VoicePhase;
  userTranscript: string;
  assistantTranscript: string;
  lastToolCall: VoiceToolCallInfo | null;
  errorMessage: string | null;
  muted: boolean;
  userAudioLevel: number;
  engine?: VoiceEngineKind;
  onToggleEngine?: () => void;
  onOpenSetup?: () => void;
  onToggleMute: () => void;
  onInterrupt: () => void;
  onHangUp: () => void;
  onRetry?: () => void;
}

export function CallAgentBanner({
  status,
  phase,
  userTranscript,
  assistantTranscript,
  lastToolCall,
  errorMessage,
  muted,
  userAudioLevel,
  engine,
  onToggleEngine,
  onOpenSetup,
  onToggleMute,
  onInterrupt,
  onHangUp,
  onRetry,
}: CallAgentBannerProps) {
  let primaryText = "Listening...";
  let secondaryText = "";

  if (status === "connecting") {
    primaryText = "Connecting voice...";
  } else if (status === "error") {
    primaryText = errorMessage || "Voice connection error";
  } else if (phase === "thinking") {
    primaryText = formatToolCallLabel(lastToolCall);
    secondaryText = userTranscript.trim();
  } else if (phase === "speaking") {
    primaryText = assistantTranscript.trim() || "Speaking...";
  } else {
    primaryText = userTranscript.trim() || (muted ? "Microphone muted" : "Listening...");
  }

  const meterScale = muted ? 0 : Math.min(1, Math.max(0.08, userAudioLevel * 4));
  const showWave = status === "connected" && (phase === "listening" || phase === "speaking" || phase === "thinking");
  const showMeter = status === "connected" && phase === "listening";
  const waveWeights = [0.46, 0.84, 1, 0.74, 0.5] as const;

  return (
    <div
      className="call-agent-banner"
      role="status"
      aria-live="polite"
      data-status={status}
      data-phase={phase}
    >
      <div className="call-agent-status-cluster">
        {status === "error" ? (
          <AlertTriangle className="call-agent-error-icon" size={16} aria-hidden="true" />
        ) : (
          <span className="call-agent-pulse-dot" data-status={status} data-phase={phase} />
        )}
        {showWave && (
          <span
            className="call-agent-wave"
            data-phase={phase}
            data-muted={phase === "listening" && muted ? "true" : undefined}
            aria-hidden="true"
          >
            {waveWeights.map((weight, index) => (
              <span
                key={index}
                className="call-agent-wave-bar"
                style={
                  phase === "listening"
                    ? { transform: `scaleY(${muted ? 0.16 : Math.min(1, Math.max(0.18, meterScale * weight))})` }
                    : undefined
                }
              />
            ))}
          </span>
        )}
        {showMeter && (
          <span className="call-agent-meter" data-muted={muted ? "true" : undefined} aria-hidden="true">
            <span
              className="call-agent-meter-fill"
              style={{ transform: `scaleX(${meterScale})` }}
            />
          </span>
        )}
        <span className="call-agent-text" title={primaryText}>
          {primaryText}
          {secondaryText ? <span className="call-agent-subtext">{secondaryText}</span> : null}
        </span>
      </div>
      <div className="call-agent-actions">
        {engine === "eleven-hq" && onOpenSetup ? (
          <button
            type="button"
            className="call-agent-pill-button"
            onClick={onOpenSetup}
            title="Configure ElevenLabs API key, voice, and language"
          >
            <SlidersHorizontal size={12} aria-hidden="true" />
            <span>Setup</span>
          </button>
        ) : null}
        {engine && onToggleEngine ? (
          <button
            type="button"
            className="call-agent-pill-button"
            onClick={onToggleEngine}
            title={
              engine === "eleven-hq"
                ? "HQ · ElevenLabs Chief of Staff — tap to switch engine"
                : engine === "codex-live"
                  ? "Rich (ChatGPT Live Voice · arbor) — tap to switch to Local Spark"
                  : "Rich (Local Spark Voice) — tap to switch to ElevenLabs HQ"
            }
          >
            <span>{engine === "eleven-hq" ? "HQ · ElevenLabs" : engine === "codex-live" ? "Rich · GPT Live" : "Rich · Spark"}</span>
          </button>
        ) : null}
        {status === "error" && onRetry ? (
          <button
            type="button"
            className="call-agent-pill-button"
            onClick={onRetry}
            title="Retry voice call"
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>Retry</span>
          </button>
        ) : null}
        {status === "connected" && phase === "speaking" ? (
          <button
            type="button"
            className="call-agent-interrupt-button"
            onClick={onInterrupt}
            title="Interrupt assistant"
            aria-label="Interrupt assistant"
          >
            <Square size={11} aria-hidden="true" />
            <span>Interrupt</span>
          </button>
        ) : null}
        <button
          type="button"
          className="call-agent-mute-button"
          data-muted={muted ? "true" : undefined}
          disabled={status !== "connected"}
          onClick={onToggleMute}
          aria-pressed={muted}
          aria-label={muted ? "Unmute microphone" : "Mute microphone"}
          title={muted ? "Unmute microphone" : "Mute microphone"}
        >
          {muted ? <MicOff size={15} aria-hidden="true" /> : <Mic size={15} aria-hidden="true" />}
        </button>
        <button
          type="button"
          className="call-agent-hangup-button"
          onClick={onHangUp}
          title={status === "error" ? "Dismiss" : "Hang up"}
          aria-label={status === "error" ? "Dismiss voice error" : "Hang up call"}
        >
          <PhoneOff size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export interface VoiceCallContextValue {
  callActive: boolean;
  engine: VoiceEngineKind;
  status: LiveKitVoiceStatus;
  phase: VoicePhase;
  userTranscript: string;
  assistantTranscript: string;
  lastToolCall: VoiceToolCallInfo | null;
  errorMessage: string | null;
  muted: boolean;
  userAudioLevel: number;
  roomName: string | null;
  activePaneId: string | null;
  toggleCall: () => void;
  retryCall: () => void;
  endCall: () => void;
  toggleMute: () => void;
  interrupt: () => void;
  toggleEngine: () => void;
  openVoiceSetup: () => void;
}

const DEFAULT_DISCONNECTED_CALL: VoiceCallContextValue = {
  callActive: false,
  engine: "codex-live",
  status: "disconnected",
  phase: "listening",
  userTranscript: "",
  assistantTranscript: "",
  lastToolCall: null,
  errorMessage: null,
  muted: false,
  userAudioLevel: 0,
  roomName: null,
  activePaneId: null,
  toggleCall: () => {},
  retryCall: () => {},
  endCall: () => {},
  toggleMute: () => {},
  interrupt: () => {},
  toggleEngine: () => {},
  openVoiceSetup: () => {},
};

export const VoiceCallContext = createContext<VoiceCallContextValue>(DEFAULT_DISCONNECTED_CALL);

export interface VoiceCallProviderProps {
  selectedPaneId?: string | null;
  engine?: VoiceEngineKind;
  deps?: LiveKitVoiceDeps;
  codexLiveDeps?: CodexLiveVoiceDeps;
  children?: ReactNode;
}

export function VoiceCallProvider({
  selectedPaneId,
  engine: initialEngineProp,
  deps,
  codexLiveDeps,
  children,
}: VoiceCallProviderProps) {
  const [engine, setEngine] = useState<VoiceEngineKind>(() =>
    readInitialVoiceEngine(initialEngineProp, Boolean(deps))
  );
  const [setupOpen, setSetupOpen] = useState(false);

  const openVoiceSetup = useCallback(() => {
    setSetupOpen(true);
  }, []);

  const livekitVoice = useLiveKitVoice({ paneId: selectedPaneId, deps });
  const elevenHqVoice = useElevenHqVoice({
    paneId: selectedPaneId,
    onNeedsSetup: openVoiceSetup,
  });

  const handleCodexUnavailable = useCallback(() => {
    setEngine("spark-livekit");
    try { localStorage.setItem(VOICE_ENGINE_STORAGE_KEY, "spark-livekit"); } catch { /* ignore */ }
    void livekitVoice.startCall();
  }, [livekitVoice.startCall]);

  const codexVoice = useCodexLiveVoice({
    paneId: selectedPaneId,
    deps: codexLiveDeps,
    onUnavailable: handleCodexUnavailable,
  });

  const voice = engine === "eleven-hq" ? elevenHqVoice : engine === "codex-live" ? codexVoice : livekitVoice;
  const callActive = voice.status !== "disconnected";

  const toggleCall = useCallback(() => {
    if (voice.status !== "disconnected") {
      void voice.endCall();
    } else {
      void voice.startCall();
    }
  }, [voice.status, voice.endCall, voice.startCall]);

  const retryCall = useCallback(() => {
    void voice.startCall();
  }, [voice.startCall]);

  const endCall = useCallback(() => {
    void voice.endCall();
  }, [voice.endCall]);

  const toggleMute = useCallback(() => {
    void voice.toggleMute();
  }, [voice.toggleMute]);

  const toggleEngine = useCallback(() => {
    const next: VoiceEngineKind =
      engine === "eleven-hq" ? "codex-live" : engine === "codex-live" ? "spark-livekit" : "eleven-hq";
    const wasActive = voice.status !== "disconnected";
    setEngine(next);
    try { localStorage.setItem(VOICE_ENGINE_STORAGE_KEY, next); } catch { /* ignore */ }
    if (wasActive) {
      void voice.endCall().then(() => {
        if (next === "eleven-hq") void elevenHqVoice.startCall();
        else if (next === "codex-live") void codexVoice.startCall();
        else void livekitVoice.startCall();
      });
    }
  }, [engine, voice, elevenHqVoice.startCall, codexVoice.startCall, livekitVoice.startCall]);

  const value = useMemo<VoiceCallContextValue>(() => ({
    callActive,
    engine,
    status: voice.status,
    phase: voice.phase,
    userTranscript: voice.userTranscript,
    assistantTranscript: voice.assistantTranscript,
    lastToolCall: voice.lastToolCall,
    errorMessage: voice.errorMessage,
    muted: voice.muted,
    userAudioLevel: voice.userAudioLevel,
    roomName: voice.roomName,
    activePaneId: selectedPaneId ?? null,
    toggleCall,
    retryCall,
    endCall,
    toggleMute,
    interrupt: voice.triggerBargeIn,
    toggleEngine,
    openVoiceSetup,
  }), [
    callActive,
    engine,
    voice.status,
    voice.phase,
    voice.userTranscript,
    voice.assistantTranscript,
    voice.lastToolCall,
    voice.errorMessage,
    voice.muted,
    voice.userAudioLevel,
    voice.roomName,
    selectedPaneId,
    toggleCall,
    retryCall,
    endCall,
    toggleMute,
    voice.triggerBargeIn,
    toggleEngine,
    openVoiceSetup,
  ]);

  return (
    <VoiceCallContext.Provider value={value}>
      {children}
      <VoiceSetupWizard
        open={setupOpen}
        onClose={() => setSetupOpen(false)}
        onConfiguredAndLaunch={() => {
          setEngine("eleven-hq");
          try { localStorage.setItem(VOICE_ENGINE_STORAGE_KEY, "eleven-hq"); } catch { /* ignore */ }
          void elevenHqVoice.startCall();
        }}
      />
    </VoiceCallContext.Provider>
  );
}

export function useVoiceCall(): VoiceCallContextValue {
  return useContext(VoiceCallContext);
}

export function useCallAgent(_props?: Partial<CallAgentProps>): VoiceCallContextValue {
  return useVoiceCall();
}
