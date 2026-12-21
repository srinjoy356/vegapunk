import { useEffect, useState, type ReactNode } from "react";
import { SPRITE_ANIMS, type AnimationStrip } from "../officeAssets.js";
import { DELIVERY_STAGE_CSS } from "./morningNewspaperStyles.js";
import { UI_PNG } from "./uiAssets.js";

export type DeliveryPhase = "walking" | "opening" | "delivering" | "delivered";

const NEWSPAPER_OFFICE_SCENE = "./newspaper/newspaperoffice.webp";

function stripForPhase(phase: DeliveryPhase): AnimationStrip | undefined {
  const anims = SPRITE_ANIMS.pythagoras;
  if (!anims) return undefined;
  if (phase === "walking") return anims.move.west;
  if (phase === "opening") return anims.read;
  return anims.celebrate;
}

function CourierSpriteStrip({ phase }: { phase: DeliveryPhase }) {
  const strip = stripForPhase(phase);
  const [frameIdx, setFrameIdx] = useState(0);

  useEffect(() => {
    setFrameIdx(0);
    if (!strip || strip.frameCount <= 1) return;
    const intervalMs = Math.max(45, Math.round(1000 / Math.max(1, strip.fps)));
    const timer = window.setInterval(() => {
      setFrameIdx((prev) => (prev + 1) % strip.frameCount);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [phase, strip]);

  if (!strip) return null;

  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
      }}
    >
      <img
        src={strip.src}
        alt={`Pythagoras ${phase}`}
        draggable={false}
        style={{
          display: "block",
          height: "100%",
          maxWidth: "none",
          width: `${strip.frameCount * 100}%`,
          imageRendering: "pixelated",
          transform: `translateX(-${(frameIdx / strip.frameCount) * 100}%)`,
        }}
      />
    </div>
  );
}

/**
 * Animates Pythagoras walking from the newspaper kiosk into the exact center of the
 * dispatch office scene, performing the opening-book animation, and delivering the paper.
 */
export function PythagorasDeliveryStage({
  shiftId,
  initialPhase,
  children,
}: {
  shiftId: string;
  initialPhase?: DeliveryPhase;
  children: ReactNode;
}) {
  const defaultPhase: DeliveryPhase =
    initialPhase ?? (typeof window === "undefined" ? "delivered" : "walking");
  const [phase, setPhase] = useState<DeliveryPhase>(defaultPhase);
  const [walkSettled, setWalkSettled] = useState(defaultPhase !== "walking");
  const [runCounter, setRunCounter] = useState(0);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (initialPhase === "delivered") return;
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setPhase("delivered");
      return;
    }

    setPhase("walking");
    setWalkSettled(false);
    const stepTimer = window.setTimeout(() => setWalkSettled(true), 40);
    const walkDone = window.setTimeout(() => setPhase("opening"), 800);
    const openDone = window.setTimeout(() => setPhase("delivering"), 2150);
    const deliverDone = window.setTimeout(() => setPhase("delivered"), 2950);

    return () => {
      window.clearTimeout(stepTimer);
      window.clearTimeout(walkDone);
      window.clearTimeout(openDone);
      window.clearTimeout(deliverDone);
    };
  }, [runCounter, initialPhase, shiftId]);

  const courierLeft = phase === "walking" && !walkSettled ? "72%" : "50%";
  const isAnimating = phase !== "delivered";

  const statusText =
    phase === "walking"
      ? "Pythagoras is bringing the morning edition from the kiosk..."
      : phase === "opening"
        ? "Pythagoras opens the dispatch book..."
        : "Delivering Morning Newspaper...";

  return (
    <div className="vp-delivery-wrap" data-testid="pythagoras-delivery-stage" data-phase={phase}>
      <style>{DELIVERY_STAGE_CSS}</style>

      {isAnimating ? (
        <div className="vp-delivery-stage">
          <div className="vp-delivery-scene">
            <img
              src={NEWSPAPER_OFFICE_SCENE}
              alt="Egghead Dispatch Delivery Office"
              className="vp-delivery-scene-bg"
              draggable={false}
            />
            <div className="vp-delivery-scene-top">
              <div className="vp-delivery-shift-pill" data-testid="delivery-shift-id">
                <img src={UI_PNG.badgeShift} alt="SHIFT" />
                <span>{shiftId}</span>
              </div>
              <button
                type="button"
                className="vp-delivery-png-btn"
                data-testid="skip-delivery-btn"
                aria-label="Skip Animation"
                onClick={() => setPhase("delivered")}
              >
                <img src={UI_PNG.btnSkipAnimation} alt="Skip Animation" />
                <span className="sr-only">Skip Animation</span>
              </button>
            </div>

            <div className="vp-delivery-courier" style={{ left: courierLeft }}>
              <CourierSpriteStrip phase={phase} />
            </div>

            {phase === "delivering" && (
              <div className="vp-delivery-paper-bundle">EXTRA! MORNING EDITION</div>
            )}

            <div className="vp-delivery-scene-bottom">
              <div className="vp-delivery-status">{statusText}</div>
              <div className="vp-delivery-sub">
                {phase === "opening"
                  ? "Performing ledger verification book-opening sequence"
                  : "Vegapunk Autonomous Shift Dispatch"}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="vp-delivery-topbar">
            <div className="vp-delivery-topbar-left">
              <span>DELIVERED BY PYTHAGORAS</span>
              <div className="vp-delivery-shift-pill" data-testid="delivery-shift-id">
                <img src={UI_PNG.badgeShift} alt="SHIFT" />
                <span>{shiftId}</span>
              </div>
            </div>
            <button
              type="button"
              className="vp-delivery-png-btn"
              data-testid="replay-delivery-btn"
              aria-label="Replay Animation"
              onClick={() => setRunCounter((n) => n + 1)}
            >
              <img src={UI_PNG.btnReplayAnimation} alt="Replay Animation" />
              <span className="sr-only">Replay Animation</span>
            </button>
          </div>
          <div className="vp-newspaper-reveal">{children}</div>
        </>
      )}
    </div>
  );
}
