import type { VoiceScriptLine } from "@vegapunk/report";

export interface SpeechBriefingController {
  pause: () => void;
  resume: () => void;
  stop: () => void;
}

/**
 * Thin browser-only Web Speech API wrapper. Excluded from coverage in vitest/sonar;
 * VoiceBriefingPlayer renders the transcript unconditionally and hides playback controls if unavailable.
 */
export function isSpeechBriefingAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

export function playSpeechBriefing(
  lines: readonly VoiceScriptLine[],
  callbacks: {
    onLineStart?: (index: number) => void;
    onDone?: () => void;
    onError?: () => void;
  }
): SpeechBriefingController {
  if (!isSpeechBriefingAvailable() || lines.length === 0) {
    callbacks.onDone?.();
    return { pause: () => undefined, resume: () => undefined, stop: () => undefined };
  }

  const synth = window.speechSynthesis;
  let cancelled = false;
  synth.cancel();
  const voices = synth.getVoices();

  const speakAt = (idx: number) => {
    if (cancelled || idx >= lines.length) {
      if (!cancelled) {
        callbacks.onDone?.();
      }
      return;
    }
    const line = lines[idx]!;
    const rawSpoken = (line.spokenText ?? line.text)
      .replaceAll(/\bAaK[A-Za-z0-9_-]{6,}\b/g, "the issue id")
      .replaceAll(/\bShift\s+(?:night|live|final|fake|real)-[A-Za-z0-9_-]+\b/gi, "the night shift")
      .replaceAll(/\b1\s+([a-z]+)\((?:es|s)\)/gi, "1 $1")
      .replaceAll("(es)", "es")
      .replaceAll("(s)", "s");
    const speechText =
      rawSpoken.length > 0 && rawSpoken[0]! >= "a" && rawSpoken[0]! <= "z"
        ? `${rawSpoken[0]!.toUpperCase()}${rawSpoken.slice(1)}`
        : rawSpoken;
    const utterance = new SpeechSynthesisUtterance(speechText);
    utterance.pitch = line.pitch;
    utterance.rate = line.rate;
    if (voices.length > 0) {
      const english = voices.filter((v) => v.lang.toLowerCase().startsWith("en"));
      const pool = english.length > 0 ? english : voices;
      utterance.voice = pool[idx % pool.length] ?? null;
    }
    utterance.onstart = () => {
      if (!cancelled) {
        callbacks.onLineStart?.(idx);
      }
    };
    utterance.onend = () => speakAt(idx + 1);
    utterance.onerror = () => {
      cancelled = true;
      callbacks.onError?.();
    };
    synth.speak(utterance);
  };

  speakAt(0);

  return {
    pause: () => synth.pause(),
    resume: () => synth.resume(),
    stop: () => {
      cancelled = true;
      synth.cancel();
      callbacks.onDone?.();
    },
  };
}
