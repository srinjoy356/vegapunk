import { useEffect, useState, type ReactNode } from "react";
import { SPRITE_ANIMS, type AnimationStrip } from "../officeAssets.js";
import { DELIVERY_STAGE_CSS } from "./morningNewspaperStyles.js";

export type DeliveryPhase = "walking" | "opening" | "delivering" | "delivered";

function stripForPhase(phase: DeliveryPhase): AnimationStrip | undefined {
  const anims = SPRITE_ANIMS.pythagoras;
  if (!anims) return undefined;
  if (phase === "walking") return anims.move.east;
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
 * Animates Pythagoras walking in, performing the opening-book animation, and delivering
 * the Morning Newspaper broadsheet before handing off cleanly to the delivered paper.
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
  const [walkInCenter, setWalkInCenter] = useState(defaultPhase !== "walking");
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
    setWalkInCenter(false);
    const stepTimer = window.setTimeout(() => setWalkInCenter(true), 40);
    const walkDone = window.setTimeout(() => setPhase("opening"), 1000);
    const openDone = window.setTimeout(() => setPhase("delivering"), 2250);
    const deliverDone = window.setTimeout(() => setPhase("delivered"), 2950);

    return () => {
      window.clearTimeout(stepTimer);
      window.clearTimeout(walkDone);
      window.clearTimeout(openDone);
      window.clearTimeout(deliverDone);
    };
  }, [runCounter, initialPhase, shiftId]);

  const courierLeft = phase === "walking" && !walkInCenter ? "14%" : "50%";
  const isAnimating = phase !== "delivered";

  const statusText =
    phase === "walking"
      ? "Pythagoras is approaching with the morning edition..."
      : phase === "opening"
        ? "Pythagoras opens the dispatch book..."
        : "Delivering Morning Newspaper...";

  return (
    <div className="vp-delivery-wrap" data-testid="pythagoras-delivery-stage" data-phase={phase}>
      <style>{DELIVERY_STAGE_CSS}</style>
      <div className="vp-delivery-topbar">
        <span>
          {isAnimating
            ? `DISPATCH DELIVERY · SHIFT ${shiftId.toUpperCase()}`
            : `DELIVERED BY PYTHAGORAS · SHIFT ${shiftId.toUpperCase()}`}
        </span>
        {isAnimating ? (
          <button
            type="button"
            className="vp-delivery-btn"
            data-testid="skip-delivery-btn"
            onClick={() => setPhase("delivered")}
          >
            Skip Animation
          </button>
        ) : (
          <button
            type="button"
            className="vp-delivery-btn"
            data-testid="replay-delivery-btn"
            onClick={() => setRunCounter((n) => n + 1)}
          >
            Replay Pythagoras Delivery
          </button>
        )}
      </div>

      {isAnimating && (
        <div className="vp-delivery-stage">
          <div className="vp-delivery-track">
            {phase === "opening" && <div className="vp-delivery-book-glow" />}
            <div className="vp-delivery-courier" style={{ left: courierLeft }}>
              <CourierSpriteStrip phase={phase} />
            </div>
            {phase === "delivering" && (
              <div className="vp-delivery-paper-bundle">EXTRA! MORNING EDITION</div>
            )}
          </div>
          <div className="vp-delivery-status">{statusText}</div>
          <div className="vp-delivery-sub">
            {phase === "opening"
              ? "Performing ledger verification book-opening sequence"
              : "Vegapunk Autonomous Shift Dispatch"}
          </div>
        </div>
      )}

      {!isAnimating && <div className="vp-newspaper-reveal">{children}</div>}
    </div>
  );
}
