/**
 * The alert sound: a crisp synthesized Web Audio API bell chime the open tab plays itself when
 * an alert is due. Zero external audio files needed — clean sine + harmonic decay. It is page
 * audio, not a system notification, so it is heard where notifications stay quiet - a macOS
 * Focus, Do Not Disturb - as long as a tab of the app is open.
 *
 * A browser lets a page play audio only after the user interacted with it, so the audio context
 * is made and resumed from a tap, click, or key (`unlockAlertSound`); until then a chime is
 * skipped, never queued to sound late.
 *
 * A 1.5s cooldown prevents simultaneous transitions from overlapping. A preview (`previewAlertSound`)
 * bypasses the cooldown so toggling Sound ON plays immediately.
 */

export type AlertSoundKind = "blocked" | "done";

/**
 * Each chime's strike frequencies in Hz:
 * - `done`: gentle single bell chime (A5)
 * - `blocked`: distinct double bell chime (E5 -> A5, waiting for reply)
 */
export const CHIME_NOTES: Readonly<Record<AlertSoundKind, readonly number[]>> = {
  done: [880],
  blocked: [659.25, 880],
};
const NOTE_GAP_S = 0.18;
const NOTE_LENGTH_S = 0.55;
export const CHIME_COOLDOWN_S = 1.5;
const PEAK_GAIN = 0.22;

/** Harmonic partials for a clean, pleasant bell timbre: [frequency multiplier, relative gain, decay seconds]. */
const BELL_PARTIALS: readonly (readonly [number, number, number])[] = [
  [1, 1, NOTE_LENGTH_S],
  [2, 0.24, 0.26],
  [3, 0.07, 0.15],
];

let context: AudioContext | null = null;

interface Scheduled {
  audio: AudioContext;
  start: number;
  wanters: (() => boolean)[];
  cancelled: boolean;
  cancel: () => void;
}

let sounding: {
  audio: AudioContext;
  until: number;
  cooldownUntil: number;
  question: number;
  questionStart: number;
  questionSound: Scheduled | null;
} | null = null;

const queued = new Set<Scheduled>();

function contextClass(): typeof AudioContext | undefined {
  return globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
}

/** From a user gesture: lets this tab's later chimes play. Resolves whether it can play now. */
export async function unlockAlertSound(): Promise<boolean> {
  const Context = contextClass();
  if (!Context) return false;
  if (!context || context.state === "closed") context = new Context();
  if (context.state !== "running") {
    try {
      await context.resume();
    } catch {
      return false;
    }
  }
  return context.state === "running";
}

export function canPlayAlertSound(): boolean {
  return context?.state === "running";
}

/**
 * Plays `kind` if unlocked and outside the 1.5s cooldown.
 * `wanted` is this caller's own predicate so a queued chime muted meanwhile can be cancelled.
 */
export function playAlertSound(kind: AlertSoundKind, wanted: () => boolean = () => true): boolean | Promise<boolean> {
  const audio = context;
  if (audio?.state !== "running") return false;
  const result = chime(audio, kind, false);
  if (result === null) return false;
  const { start, sound } = result;
  if (start <= audio.currentTime || sound === null) return true;
  sound.wanters.push(wanted);
  queued.add(sound);
  return new Promise((resolve) => {
    const check = () => {
      if (sound.cancelled || audio.state !== "running" || context !== audio) { resolve(false); return; }
      const remaining = start - audio.currentTime;
      if (remaining > 0) { setTimeout(check, Math.ceil(remaining * 1_000)); return; }
      queued.delete(sound);
      resolve(wanted());
    };
    check();
  });
}

/** Asks every scheduled chime whether any caller still wants it (a pane muted meanwhile), and silences each one none does. */
export function recheckAlertSounds(): void {
  for (const sound of [...queued]) {
    if (sound.start <= sound.audio.currentTime) { queued.delete(sound); continue; }
    if (!sound.wanters.some((wanted) => wanted())) { queued.delete(sound); sound.cancel(); }
  }
}

/** Settings / toolbar preview of the chime: plays immediately, bypassing cooldown. */
export function previewAlertSound(): void {
  const audio = context;
  if (audio?.state === "running") chime(audio, "done", true);
}

/**
 * Synthesizes a clean bell strike (sine + harmonic partials with exponential decay) at `at`.
 */
function scheduleBellStrike(
  audio: AudioContext,
  frequency: number,
  at: number,
  gains: GainNode[],
  oscillators: OscillatorNode[],
): void {
  for (const [multiplier, relativeGain, decayS] of BELL_PARTIALS) {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency * multiplier;
    const peak = Math.max(0.0002, PEAK_GAIN * relativeGain);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + decayS);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(at);
    oscillator.stop(at + decayS);
    gains.push(gain);
    oscillators.push(oscillator);
  }
}

function chime(
  audio: AudioContext,
  kind: AlertSoundKind,
  preview = false,
): { start: number; sound: Scheduled | null } | null {
  const now = audio.currentTime;
  const active = sounding !== null && sounding.audio === audio ? sounding : null;
  const current = active !== null && active.until > now ? active : null;
  const inCooldown = active !== null && active.cooldownUntil > now;

  // Enforce 1.5s debounce/cooldown for non-preview chimes so simultaneous transitions don't overlap
  if (!preview && inCooldown && current === null) {
    return null;
  }

  const question = current !== null && current.question > now && current.questionSound?.cancelled !== true;
  if (current && !preview && (kind === "done" || question)) {
    if (kind === "done" || current.questionStart <= now) return { start: now, sound: null };
    return { start: current.questionStart, sound: current.questionSound };
  }
  if (!preview && inCooldown && kind === "done") {
    return null;
  }

  const start = current ? current.until : now;
  const notes = CHIME_NOTES[kind];
  const gains: GainNode[] = [];
  const oscillators: OscillatorNode[] = [];
  notes.forEach((frequency, index) => {
    scheduleBellStrike(audio, frequency, start + index * NOTE_GAP_S, gains, oscillators);
  });
  const until = start + (notes.length - 1) * NOTE_GAP_S + NOTE_LENGTH_S;
  const cooldownUntil = preview ? Math.max(active?.cooldownUntil ?? 0, until) : start + CHIME_COOLDOWN_S;

  const sound: Scheduled | null = start > now ? {
    audio, start, wanters: [], cancelled: false,
    cancel: () => {
      sound!.cancelled = true;
      for (const oscillator of oscillators) oscillator.stop(audio.currentTime);
      for (const gain of gains) gain.disconnect();
      if (sounding === mine) sounding = current;
    },
  } : null;

  const asks = kind === "blocked" && !preview;
  const mine = {
    audio,
    until,
    cooldownUntil,
    question: asks ? until : current?.question ?? 0,
    questionStart: asks ? start : current?.questionStart ?? 0,
    questionSound: asks ? sound : current?.questionSound ?? null,
  };
  sounding = mine;
  return { start, sound };
}
