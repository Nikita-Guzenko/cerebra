import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Eye, EyeOff, Loader2, Mic, RotateCcw, Sparkles, X } from "lucide-react";
import "./VoiceSetupWizard.css";

export interface VoiceSetupStatus {
  configured: boolean;
  hasApiKey: boolean;
  hasAgent: boolean;
  agentId: string | null;
  voiceId: string;
  voiceName: string;
  language: "en" | "ru";
  agentName: string;
  maskedApiKey: string | null;
}

export interface VoiceOptionItem {
  voice_id: string;
  name: string;
  category?: string;
}

export interface VoiceSetupWizardProps {
  open: boolean;
  onClose: () => void;
  onConfiguredAndLaunch: () => void;
}

const FALLBACK_VOICES: VoiceOptionItem[] = [
  { voice_id: "cjVigY5qzO86Huf0OWal", name: "Eric — Smooth & Trustworthy" },
  { voice_id: "21m00Tcm4TlvDq8ikWAM", name: "Rachel — Calm & Clear" },
  { voice_id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah — Warm & Natural" },
  { voice_id: "JBFqnCBsd6RMkjVDRZzb", name: "George — Warm British" },
  { voice_id: "Xb7hH8MSUJpSbSDYk0k2", name: "Alice — Confident & Crisp" },
  { voice_id: "pNInz6obpgDQGcFmaJgB", name: "Adam — Deep & Direct" },
];

export function VoiceSetupWizard({ open, onClose, onConfiguredAndLaunch }: VoiceSetupWizardProps) {
  const [status, setStatus] = useState<VoiceSetupStatus | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [voices, setVoices] = useState<VoiceOptionItem[]>(FALLBACK_VOICES);
  const [voiceId, setVoiceId] = useState(FALLBACK_VOICES[0]!.voice_id);
  const [language, setLanguage] = useState<"en" | "ru">("en");
  const [testingKey, setTestingKey] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadStatusAndVoices = useCallback(async () => {
    try {
      const statusRes = await fetch("/api/eleven-hq/status");
      const statusData = (await statusRes.json().catch(() => ({}))) as VoiceSetupStatus & { ok?: boolean };
      if (statusRes.ok && statusData.ok !== false) {
        setStatus(statusData);
        if (statusData.voiceId) setVoiceId(statusData.voiceId);
        if (statusData.language === "ru" || statusData.language === "en") {
          setLanguage(statusData.language);
        }
      }
      const voicesRes = await fetch("/api/eleven-hq/voices");
      const voicesData = (await voicesRes.json().catch(() => ({}))) as { ok?: boolean; voices?: VoiceOptionItem[] };
      if (voicesRes.ok && Array.isArray(voicesData.voices) && voicesData.voices.length > 0) {
        setVoices(voicesData.voices);
        setVoiceId((current) =>
          voicesData.voices!.some((v) => v.voice_id === current) ? current : voicesData.voices![0]!.voice_id
        );
      }
    } catch {
      // Keep fallback curated voices if server is temporarily unreachable
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotice(null);
    setApiKey("");
    void loadStatusAndVoices();
  }, [open, loadStatusAndVoices]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleTestKey = async () => {
    setError(null);
    setNotice(null);
    setTestingKey(true);
    try {
      const res = await fetch("/api/eleven-hq/test-key", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey: apiKey.trim() || undefined }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || "API key check failed");
      }
      const voicesRes = await fetch("/api/eleven-hq/voices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey: apiKey.trim() || undefined }),
      });
      const voicesData = (await voicesRes.json().catch(() => ({}))) as { voices?: VoiceOptionItem[] };
      if (voicesRes.ok && Array.isArray(voicesData.voices) && voicesData.voices.length > 0) {
        setVoices(voicesData.voices);
      }
      setNotice("API key verified and voices loaded from ElevenLabs.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not verify ElevenLabs API key");
    } finally {
      setTestingKey(false);
    }
  };

  const handleCreateAndLaunch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (!apiKey.trim() && !status?.hasApiKey) {
      setError("Paste your ElevenLabs API key to create your voice agent.");
      return;
    }

    setSubmitting(true);
    try {
      const selectedVoice = voices.find((v) => v.voice_id === voiceId);
      const res = await fetch("/api/eleven-hq/setup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          apiKey: apiKey.trim() || undefined,
          voiceId,
          voiceName: selectedVoice?.name || voiceId,
          language,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as VoiceSetupStatus & { ok?: boolean; error?: string };
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `Setup failed (${res.status})`);
      }
      setStatus(data);
      onClose();
      onConfiguredAndLaunch();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create ElevenLabs voice agent");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async () => {
    setError(null);
    setNotice(null);
    setResetting(true);
    try {
      const res = await fetch("/api/eleven-hq/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clearKey: false }),
      });
      const data = (await res.json().catch(() => ({}))) as VoiceSetupStatus & { ok?: boolean; error?: string };
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || "Could not reset voice agent");
      }
      setStatus(data);
      setNotice("Voice agent configuration cleared. Choose a voice & language and create a new agent.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset voice agent");
    } finally {
      setResetting(false);
    }
  };

  return (
    <div
      className="voice-setup-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="voice-setup-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="voice-setup-modal" onSubmit={handleCreateAndLaunch}>
        <div className="voice-setup-header">
          <div className="voice-setup-title-wrap">
            <span className="voice-setup-badge" aria-hidden="true">
              <Sparkles size={18} />
            </span>
            <div>
              <h2 id="voice-setup-title" className="voice-setup-title">
                Voice Agent Setup
              </h2>
              <p className="voice-setup-subtitle">
                Connect ElevenLabs in one click and talk to your Cerebra workspace.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="voice-setup-close"
            onClick={onClose}
            aria-label="Close voice setup"
          >
            <X size={18} />
          </button>
        </div>

        <div className="voice-setup-body">
          {status?.configured ? (
            <div className="voice-setup-status-card">
              <span>
                Active agent: <strong>{status.agentId}</strong> ({status.language.toUpperCase()})
              </span>
              <button
                type="button"
                className="voice-setup-test-btn"
                onClick={handleReset}
                disabled={resetting || submitting}
                title="Clear saved agent ID to reconfigure from scratch"
              >
                <RotateCcw size={12} style={{ marginRight: 4, verticalAlign: "-1px" }} />
                Reset
              </button>
            </div>
          ) : null}

          <div className="voice-setup-field">
            <div className="voice-setup-label-row">
              <label htmlFor="eleven-api-key-input" className="voice-setup-label">
                1. ElevenLabs API Key
              </label>
              <a
                className="voice-setup-link"
                href="https://elevenlabs.io/app/settings/api-keys"
                target="_blank"
                rel="noopener noreferrer"
              >
                Get API key
              </a>
            </div>
            <div className="voice-setup-input-row">
              <div className="voice-setup-input-wrap">
                <input
                  id="eleven-api-key-input"
                  type={showKey ? "text" : "password"}
                  className="voice-setup-input has-toggle"
                  placeholder={status?.hasApiKey ? `Saved (${status.maskedApiKey}) — leave blank to keep` : "sk_..."}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="voice-setup-eye"
                  onClick={() => setShowKey((v) => !v)}
                  aria-label={showKey ? "Hide API key" : "Show API key"}
                >
                  {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              <button
                type="button"
                className="voice-setup-test-btn"
                onClick={handleTestKey}
                disabled={testingKey || submitting || (!apiKey.trim() && !status?.hasApiKey)}
              >
                {testingKey ? "Testing…" : "Test Key"}
              </button>
            </div>
            <p className="voice-setup-hint">
              Saved locally in your machine&apos;s Cerebra config directory with <code>0600</code> permissions.
            </p>
          </div>

          <div className="voice-setup-field">
            <label htmlFor="eleven-voice-select" className="voice-setup-label">
              2. Voice
            </label>
            <select
              id="eleven-voice-select"
              className="voice-setup-select"
              value={voiceId}
              onChange={(e) => setVoiceId(e.target.value)}
            >
              {voices.map((voice) => (
                <option key={voice.voice_id} value={voice.voice_id}>
                  {voice.name}
                </option>
              ))}
            </select>
          </div>

          <div className="voice-setup-field">
            <span className="voice-setup-label">3. Primary Language</span>
            <div className="voice-setup-lang-group" role="group" aria-label="Voice agent language">
              <button
                type="button"
                className={`voice-setup-lang-btn${language === "en" ? " is-active" : ""}`}
                onClick={() => setLanguage("en")}
                aria-pressed={language === "en"}
              >
                EN · English
              </button>
              <button
                type="button"
                className={`voice-setup-lang-btn${language === "ru" ? " is-active" : ""}`}
                onClick={() => setLanguage("ru")}
                aria-pressed={language === "ru"}
              >
                RU · Русский
              </button>
            </div>
            <p className="voice-setup-hint">
              Bilingual mode is enabled automatically so you can switch between English and Russian mid-call.
            </p>
          </div>

          {error ? (
            <div className="voice-setup-alert is-error" role="alert">
              <span>{error}</span>
            </div>
          ) : null}

          {notice ? (
            <div className="voice-setup-alert is-success" role="status">
              <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{notice}</span>
            </div>
          ) : null}
        </div>

        <div className="voice-setup-footer">
          <button
            type="button"
            className="voice-setup-secondary-btn"
            onClick={onClose}
            disabled={submitting}
          >
            Cancel
          </button>
          <div className="voice-setup-footer-right">
            {status?.configured ? (
              <button
                type="button"
                className="voice-setup-secondary-btn"
                disabled={submitting}
                onClick={() => {
                  onClose();
                  onConfiguredAndLaunch();
                }}
              >
                <Mic size={14} style={{ marginRight: 6, verticalAlign: "-2px" }} />
                Talk Now
              </button>
            ) : null}
            <button
              type="submit"
              className="voice-setup-primary-btn"
              disabled={submitting}
            >
              {submitting ? (
                <>
                  <Loader2 size={15} className="spin" />
                  <span>Creating Agent…</span>
                </>
              ) : (
                <>
                  <Mic size={15} />
                  <span>{status?.configured ? "Recreate & Launch" : "Create & Launch Voice Agent"}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
