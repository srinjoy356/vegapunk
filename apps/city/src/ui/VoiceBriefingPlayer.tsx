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

const PORTRAITS: Record<string, string> = {
  shaka: "portrait.png",
  edison: "portrait_d64c6d.png",
  pythagoras: "portrait_a4d2d3.png",
  lilith: "portrait_807041.png",
  york: "portrait_1.png",
  atlas: "portrait_b0c6fc.png",
};

const S = ".mnp section.mnp-voice-wrap";
const LINEUP_FRAME_URL =
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='48' height='48' fill='none' stroke='%234a3520'%3E%3Cpath stroke-width='1.8' d='M10 1H38Q38 10 47 10V38Q38 38 38 47H10Q10 38 1 38V10Q10 10 10 1Z'/%3E%3Cpath d='M14 5H34Q34 14 43 14V34Q34 34 34 43H14Q14 34 5 34V14Q14 14 14 5Z'/%3E%3Ccircle cx='5' cy='5' r='2.5'/%3E%3Ccircle cx='43' cy='5' r='2.5'/%3E%3Ccircle cx='5' cy='43' r='2.5'/%3E%3Ccircle cx='43' cy='43' r='2.5'/%3E%3C/svg%3E")`;
export const VOICE_CSS = `
${S}{padding:8px 0 0;background:transparent;border:0;box-shadow:none}
${S} .bar{margin:0 0 10px}
${S} .mnp-voice-list{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;padding:10px;border:3px double #4a3520;background:repeating-linear-gradient(to bottom,transparent 0 21px,#4a352026 21px 22px),#efe3c8;list-style:none}
@media (max-width:780px){${S} .mnp-voice-list{grid-template-columns:1fr}}
${S} .mnp-voice-row{position:relative;display:flex;flex-direction:column;gap:6px;border:12px solid transparent;border-image:${LINEUP_FRAME_URL} 16 stretch;background:rgba(255,250,238,.88);padding:4px 6px}
${S} .mnp-voice-row.is-active{background:#f8e6d8;box-shadow:inset 0 0 0 2px #84261a}
${S} .mnp-voice-head{display:flex;align-items:flex-start;gap:8px}
${S} .mnp-voice-face{width:54px;height:62px;flex-shrink:0;object-fit:contain;border:1px solid #4a3520;background:#e8dcbd}
${S} .mnp-voice-titlewrap{min-width:0;flex:1}
${S} .mnp-voice-titlewrap h4{font-family:Oswald,'Arial Narrow',sans-serif;font-size:15px;line-height:1.15;letter-spacing:.03em;text-transform:uppercase;color:#24190f;margin:0}
${S} .mnp-voice-role{font-family:'Roboto Condensed',sans-serif;font-size:11px;font-weight:700;color:#4a3520;text-transform:uppercase}
${S} .mnp-voice-meta-row{display:grid;grid-template-columns:1fr 1fr;gap:8px;border-top:1px solid #4a352080;border-bottom:1px solid #4a352080;padding:4px 0;font-family:'Roboto Condensed',sans-serif;font-size:11px;line-height:1.25}
${S} .mnp-voice-meta-row b{display:block;color:#24190f;text-transform:uppercase}
${S} .mnp-voice-text{flex:1;margin:2px 0;font-family:'PT Serif',Georgia,serif;font-size:12.5px;line-height:1.42;color:#24190f;background:none;border:0;padding:0}
${S} .mnp-voice-text::before{display:none}
${S} .mnp-voice-ev{font-family:ui-monospace,Consolas,monospace;font-size:10px;line-height:1.35;color:#5a4e3c;border-top:1px dashed #4a352066;padding-top:4px;overflow-wrap:anywhere}
.mnp.is-night-edition section.mnp-voice-wrap .mnp-voice-list{background:rgba(15,23,42,.82);border-color:#64748b}
.mnp.is-night-edition section.mnp-voice-wrap .mnp-voice-row{background:rgba(15,23,42,.88);color:#e5dec9}
.mnp.is-night-edition section.mnp-voice-wrap .mnp-voice-row.is-active{background:#334155;box-shadow:inset 0 0 0 2px #f87171}
.mnp.is-night-edition section.mnp-voice-wrap .mnp-voice-titlewrap h4,.mnp.is-night-edition section.mnp-voice-wrap .mnp-voice-meta-row b,.mnp.is-night-edition section.mnp-voice-wrap .mnp-voice-text{color:#e5dec9}
.mnp.is-night-edition section.mnp-voice-wrap .mnp-voice-meta-row{border-color:#475569}
.mnp.is-night-edition section.mnp-voice-wrap .mnp-voice-role,.mnp.is-night-edition section.mnp-voice-wrap .mnp-voice-ev{color:#94a3b8}
`;

/**
 * Morning Voice Briefing player driven strictly by `ReportData`, styled as vintage `.lineup-card` dossiers.
 * Hides the play button when Web Speech is unavailable while always showing the transcript.
 */
export function VoiceBriefingPlayer({
  reportData,
  asset = (file: string) => `./newspaper/${file}`,
  speechAvailableOverride,
  initialPlaybackState = "idle",
  initialActiveIndex = null,
  onStartController,
}: {
  reportData: ReportData;
  asset?: (file: string) => string;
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

  useEffect(() => () => controllerRef.current?.stop(), [script.shiftId]);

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
      <style>{VOICE_CSS}</style>
      <div className="bar">
        <h2>MORNING VOICE BRIEFING</h2>
        <span>
          {script.hasSynthetic ? "SIMULATED • " : ""}~{script.estimatedTotalSeconds}S SPOKEN •{" "}
          {script.shiftId.toUpperCase()}
        </span>
      </div>
      <div className="mnp-voice-controls">
        <span className="mnp-voice-meta">
          {script.hasSynthetic ? "SIMULATED CREW DISPATCH SCRIPT" : "SIX-SATELLITE LEDGER SPOKEN EDITION"}
        </span>
        <div className="row" style={{ marginTop: 0 }}>
          {speechAvailable ? (
            <>
              <button type="button" className="dark" data-testid="voice-play-btn" onClick={() => dispatchControl("play")}>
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
          const parenIdx = line.speakerLabel.indexOf("(");
          const shortName = parenIdx > 0 ? line.speakerLabel.slice(0, parenIdx).trim() : line.speakerLabel;
          const roleText = parenIdx > 0 ? line.speakerLabel.slice(parenIdx + 1).replace(")", "").trim() : "CREW";
          return (
            <li
              key={`${line.satellite}-${idx}`}
              className={`mnp-voice-row${isActive ? " is-active" : ""}`}
              data-testid={`voice-line-${line.satellite}`}
              title={`Events: ${line.sourceEventIds.join(", ") || "shift"}`}
            >
              <div className="mnp-voice-head">
                <img className="mnp-voice-face" src={asset(PORTRAITS[line.satellite] ?? "emblem.png")} alt={shortName} />
                <div className="mnp-voice-titlewrap">
                  <h4>{shortName.toUpperCase()}</h4>
                  <div className="mnp-voice-role">{roleText.toUpperCase()}</div>
                  {isActive && <span className="stamp-pill is-human">SPEAKING</span>}
                </div>
              </div>
              <div className="mnp-voice-meta-row">
                <div>
                  <b>VOICE:</b>
                  {line.pitch.toFixed(2)}p · {line.rate.toFixed(2)}x
                </div>
                <div>
                  <b>DURATION:</b>
                  ~{line.durationSecondsEst}s
                </div>
              </div>
              <p className="mnp-voice-text">{line.text}</p>
              <div className="mnp-voice-ev">
                <b>EVENTS:</b>{" "}
                {line.sourceEventIds.length > 0 ? line.sourceEventIds.join(" · ") : "shift"}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
