import { useEffect, useMemo, useRef, useState } from "react";
import { buildVoiceScript, type ReportData, type VoiceScriptLine } from "@vegapunk/report";
import {
  isSpeechBriefingAvailable,
  playSpeechBriefing,
  type SpeechBriefingController,
} from "./speechBriefingShim.js";

export type VoicePlaybackState = "idle" | "playing" | "paused";

export function resolveVoicePlayButtonLabel(state: VoicePlaybackState): string {
  if (state === "paused") {
    return "RESUME BRIEFING";
  }
  if (state === "playing") {
    return "RESTART BRIEFING";
  }
  return "PLAY BRIEFING";
}

export function beginVoicePlaybackSession(params: {
  lines: readonly VoiceScriptLine[];
  previousController: SpeechBriefingController | null;
  playImpl?: typeof playSpeechBriefing;
  onLineStart: (idx: number) => void;
  onReset: () => void;
}): SpeechBriefingController {
  params.previousController?.stop();
  const playFn = params.playImpl ?? playSpeechBriefing;
  return playFn(params.lines, {
    onLineStart: params.onLineStart,
    onDone: params.onReset,
    onError: params.onReset,
  });
}

export function performVoiceControlAction(params: {
  action: "play" | "pause" | "stop";
  speechAvailable: boolean;
  playbackState: VoicePlaybackState;
  lines: readonly VoiceScriptLine[];
  controller: SpeechBriefingController | null;
  playImpl?: typeof playSpeechBriefing;
  setController: (c: SpeechBriefingController | null) => void;
  setPlaybackState: (s: VoicePlaybackState) => void;
  setActiveIndex: (idx: number | null) => void;
  onStartController?: (c: SpeechBriefingController) => void;
}): void {
  if (params.action === "pause") {
    params.controller?.pause();
    params.setPlaybackState("paused");
    return;
  }
  if (params.action === "stop") {
    params.controller?.stop();
    params.setPlaybackState("idle");
    params.setActiveIndex(null);
    return;
  }
  if (!params.speechAvailable) {
    return;
  }
  if (params.playbackState === "paused" && params.controller) {
    params.controller.resume();
    params.setPlaybackState("playing");
    return;
  }
  const ctrl = beginVoicePlaybackSession({
    lines: params.lines,
    previousController: params.controller,
    playImpl: params.playImpl,
    onLineStart: (idx) => params.setActiveIndex(idx),
    onReset: () => {
      params.setPlaybackState("idle");
      params.setActiveIndex(null);
    },
  });
  params.setController(ctrl);
  params.onStartController?.(ctrl);
  params.setPlaybackState("playing");
  params.setActiveIndex(0);
}

/**
 * Pure React Morning Voice Briefing player driven strictly by `ReportData`.
 * Gracefully hides the play button when Web Speech API is unavailable while always showing the transcript.
 */
export function VoiceBriefingPlayer({
  reportData,
  speechAvailableOverride,
  initialPlaybackState = "idle",
  initialActiveIndex = null,
  onStartController,
}: {
  reportData: ReportData;
  speechAvailableOverride?: boolean;
  initialPlaybackState?: VoicePlaybackState;
  initialActiveIndex?: number | null;
  onStartController?: (controller: SpeechBriefingController) => void;
}) {
  const script = useMemo(() => buildVoiceScript(reportData), [reportData]);
  const speechAvailable = speechAvailableOverride ?? isSpeechBriefingAvailable();

  const [playbackState, setPlaybackState] = useState<VoicePlaybackState>(initialPlaybackState);
  const [activeIndex, setActiveIndex] = useState<number | null>(initialActiveIndex);
  const controllerRef = useRef<SpeechBriefingController | null>(null);

  useEffect(() => {
    return () => {
      controllerRef.current?.stop();
    };
  }, [script.shiftId]);

  const dispatchControl = (action: "play" | "pause" | "stop") => {
    performVoiceControlAction({
      action,
      speechAvailable,
      playbackState,
      lines: script.lines,
      controller: controllerRef.current,
      setController: (c) => {
        controllerRef.current = c;
      },
      setPlaybackState,
      setActiveIndex,
      onStartController,
    });
  };

  return (
    <section className="mnp-voice-wrap" id="briefing" data-testid="voice-briefing-section">
      <div className="bar">
        <h2>MORNING VOICE BRIEFING</h2>
        <span>
          {script.hasSynthetic ? "SIMULATED • " : ""}~{script.estimatedTotalSeconds}S SPOKEN •{" "}
          {script.shiftId.toUpperCase()}
        </span>
      </div>

      <div className="mnp-voice-controls">
        <span className="mnp-voice-meta">
          {script.hasSynthetic
            ? "SIMULATED CREW DISPATCH SCRIPT"
            : "SIX-SATELLITE LEDGER SPOKEN EDITION"}
        </span>
        <div className="row" style={{ marginTop: 0 }}>
          {speechAvailable ? (
            <>
              <button
                type="button"
                className="dark"
                data-testid="voice-play-btn"
                onClick={() => dispatchControl("play")}
              >
                {resolveVoicePlayButtonLabel(playbackState)}
              </button>
              {playbackState === "playing" && (
                <button type="button" data-testid="voice-pause-btn" onClick={() => dispatchControl("pause")}>
                  PAUSE
                </button>
              )}
              {playbackState !== "idle" && (
                <button type="button" data-testid="voice-stop-btn" onClick={() => dispatchControl("stop")}>
                  STOP
                </button>
              )}
            </>
          ) : (
            <span className="mnp-voice-unavail" data-testid="voice-unavailable-note">
              Audio playback unavailable in this browser — transcript rendered below.
            </span>
          )}
        </div>
      </div>

      <ol className="mnp-voice-list" data-testid="voice-transcript-list">
        {script.lines.map((line, idx) => {
          const isActive = activeIndex === idx;
          return (
            <li
              key={`${line.satellite}-${idx}`}
              className={`mnp-voice-row${isActive ? " is-active" : ""}`}
              data-testid={`voice-line-${line.satellite}`}
              title={`Events: ${line.sourceEventIds.join(", ") || "shift"}`}
            >
              <div className="mnp-voice-speaker">
                <b>{line.speakerLabel.toUpperCase()}</b>
                <span>
                  PITCH {line.pitch.toFixed(2)} · RATE {line.rate.toFixed(2)} · ~
                  {line.durationSecondsEst}S
                </span>
              </div>
              <p className="mnp-voice-text">{line.text}</p>
              <div className="mnp-voice-ev">
                {line.sourceEventIds.length > 0 ? line.sourceEventIds.join(" · ") : "shift"}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
