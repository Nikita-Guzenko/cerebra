import { useCallback, useEffect, useRef, useState } from "react";
import { Conversation } from "@elevenlabs/client";
import type {
  LiveKitVoiceStatus,
  UseLiveKitVoiceResult,
  VoicePhase,
  VoiceToolCallInfo,
} from "./useLiveKitVoice.ts";

export interface UseElevenHqVoiceOptions {
  paneId?: string | null;
  onNeedsSetup?: () => void;
}

async function fetchElevenHqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export function useElevenHqVoice(options: UseElevenHqVoiceOptions = {}): UseLiveKitVoiceResult {
  const [status, setStatus] = useState<LiveKitVoiceStatus>("disconnected");
  const [phase, setPhase] = useState<VoicePhase>("listening");
  const [userTranscript, setUserTranscript] = useState("");
  const [assistantTranscript, setAssistantTranscript] = useState("");
  const [lastToolCall, setLastToolCall] = useState<VoiceToolCallInfo | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);

  const conversationRef = useRef<Awaited<ReturnType<typeof Conversation.startSession>> | null>(null);
  const mutedRef = useRef(false);
  const startingRef = useRef(false);
  const cancelledRef = useRef(false);
  const activePaneRef = useRef<string | null>(options.paneId ?? null);
  const onNeedsSetupRef = useRef(options.onNeedsSetup);

  useEffect(() => {
    activePaneRef.current = options.paneId ?? null;
  }, [options.paneId]);

  useEffect(() => {
    onNeedsSetupRef.current = options.onNeedsSetup;
  }, [options.onNeedsSetup]);

  const endCall = useCallback(async () => {
    cancelledRef.current = true;
    startingRef.current = false;
    const active = conversationRef.current;
    conversationRef.current = null;
    if (active) {
      try {
        await active.endSession();
      } catch {
        // Ignore cleanup errors on disconnect
      }
    }
    mutedRef.current = false;
    setMuted(false);
    setStatus("disconnected");
    setPhase("listening");
    setLastToolCall(null);
  }, []);

  useEffect(() => {
    return () => {
      const active = conversationRef.current;
      conversationRef.current = null;
      if (active) {
        void active.endSession().catch(() => {});
      }
    };
  }, []);

  const startCall = useCallback(async () => {
    if (startingRef.current || conversationRef.current) return;
    cancelledRef.current = false;
    startingRef.current = true;
    setErrorMessage(null);
    setUserTranscript("");
    setAssistantTranscript("");
    setLastToolCall(null);
    setMuted(false);
    mutedRef.current = false;
    setStatus("connecting");
    setPhase("listening");

    try {
      const statusData = await fetchElevenHqJson<{ configured?: boolean }>("/api/eleven-hq/status");
      if (!statusData.configured) {
        startingRef.current = false;
        setStatus("disconnected");
        onNeedsSetupRef.current?.();
        return;
      }

      const probeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      probeStream.getTracks().forEach((track) => track.stop());
      if (cancelledRef.current) {
        startingRef.current = false;
        setStatus("disconnected");
        return;
      }
      const { signed_url } = await fetchElevenHqJson<{ signed_url: string }>("/api/eleven-hq/signed-url");
      if (cancelledRef.current) {
        startingRef.current = false;
        setStatus("disconnected");
        return;
      }

      const clientTools = {
        get_fleet_brief: async () => {
          setLastToolCall({ name: "get_fleet_brief", args: {} });
          setPhase("thinking");
          const data = await fetchElevenHqJson<{ brief: string }>("/api/eleven-hq/fleet-brief");
          return JSON.stringify({ brief: data.brief });
        },
        read_tab: async (params: { session?: string; turns?: number } = {}) => {
          const session = params.session || activePaneRef.current || "";
          const turns = params.turns ?? 3;
          setLastToolCall({ name: "read_tab", args: { session, turns } });
          setPhase("thinking");
          const data = await fetchElevenHqJson<{ session: string; output: string }>("/api/eleven-hq/read-tab", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ session, turns }),
          });
          return JSON.stringify({ session: data.session, output: data.output });
        },
        ask_hq: async (params: { instruction?: string; read_only?: boolean } = {}) => {
          const instruction = params.instruction || "";
          const read_only = Boolean(params.read_only);
          setLastToolCall({ name: "ask_hq", args: { instruction, read_only } });
          setPhase("thinking");
          const data = await fetchElevenHqJson<Record<string, unknown>>("/api/eleven-hq/ask-hq", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ instruction, read_only, paneId: activePaneRef.current }),
          });
          return JSON.stringify(data);
        },
      };

      const session = await Conversation.startSession({
        signedUrl: signed_url,
        clientTools,
        onConnect: () => {
          setStatus("connected");
          setPhase("listening");
        },
        onDisconnect: () => {
          conversationRef.current = null;
          startingRef.current = false;
          mutedRef.current = false;
          setMuted(false);
          setStatus("disconnected");
          setPhase("listening");
          setLastToolCall(null);
        },
        onModeChange: ({ mode }) => {
          setPhase(mode === "speaking" ? "speaking" : "listening");
        },
        onMessage: ({ source, message }) => {
          if (!message) return;
          if (source === "user") {
            setUserTranscript(message);
          } else {
            setAssistantTranscript(message);
          }
        },
        onError: (err: unknown) => {
          const msg = typeof err === "string"
            ? err
            : (typeof err === "object" && err !== null && "message" in err && typeof (err as { message?: unknown }).message === "string")
              ? (err as { message: string }).message
              : "ElevenLabs Voice error";
          setErrorMessage(msg);
          setStatus("error");
        },
      });

      if (cancelledRef.current) {
        await session.endSession().catch(() => {});
        startingRef.current = false;
        setStatus("disconnected");
        return;
      }

      conversationRef.current = session;
      startingRef.current = false;
    } catch (err) {
      startingRef.current = false;
      conversationRef.current = null;
      const msg = err instanceof Error ? err.message : "Could not start ElevenLabs HQ Voice";
      setErrorMessage(msg);
      setStatus("error");
    }
  }, []);

  const toggleMute = useCallback(async () => {
    const active = conversationRef.current;
    if (!active) return;
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    active.setMicMuted(next);
  }, []);

  const triggerBargeIn = useCallback(() => {
    setPhase("listening");
  }, []);

  return {
    status,
    phase,
    userTranscript,
    assistantTranscript,
    lastToolCall,
    errorMessage,
    muted,
    userAudioLevel: 0,
    roomName: "eleven-hq",
    startCall,
    endCall,
    toggleMute,
    triggerBargeIn,
    sendBargeIn: triggerBargeIn,
  };
}
