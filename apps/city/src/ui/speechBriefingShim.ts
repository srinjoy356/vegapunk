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
    const utterance = new SpeechSynthesisUtterance(line.text);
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
