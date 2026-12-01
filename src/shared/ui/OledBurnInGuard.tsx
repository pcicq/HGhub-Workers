import { useCallback, useEffect, useRef, useState } from "react";
import { tr } from "../i18n";

const DEFAULT_DIM_MS = 180_000;
const PIXEL_SHIFT_MS = 60_000;
const HINT_DRIFT_MS = 30_000;
const POINTER_MOVE_THROTTLE_MS = 800;

/** Subtle ±2px pixel-shift orbit applied only to static HUD/nav chrome, never to <video>. */
const SHIFT_PATH: readonly (readonly [number, number])[] = [
  [0, 0], [2, 0], [2, 2], [0, 2], [-2, 2], [-2, 0], [-2, -2], [0, -2], [2, -2],
];

/** Low-luminance wake-hint positions (% viewport) so even the screensaver copy never stays static. */
const HINT_POSITIONS: readonly (readonly [number, number])[] = [
  [34, 34], [66, 38], [50, 56], [36, 66], [64, 64], [48, 38],
];

function hasActiveVideoPlayback(): boolean {
  const videos = document.querySelectorAll("video");
  for (const video of videos) {
    if (!video.paused && !video.ended && video.readyState >= 2) return true;
  }
  return false;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function clearRootOledState() {
  const root = document.documentElement;
  delete root.dataset.oledGuard;
  root.style.removeProperty("--oled-shift-x");
  root.style.removeProperty("--oled-shift-y");
}

type Props = {
  enabled: boolean;
  /** Idle duration before black-curtain protection activates (ONLY when no video is playing). */
  dimAfterMs?: number;
  edition?: "standard" | "tv";
};

export default function OledBurnInGuard({
  enabled,
  dimAfterMs = DEFAULT_DIM_MS,
  edition = "standard",
}: Props) {
  const [dimmed, setDimmed] = useState(false);
  const [hintIdx, setHintIdx] = useState(0);
  const dimmedRef = useRef(false);
  dimmedRef.current = dimmed;

  const dimTimerRef = useRef<number | undefined>(undefined);
  const lastMoveRef = useRef(0);

  const clearTimers = useCallback(() => {
    window.clearTimeout(dimTimerRef.current);
    dimTimerRef.current = undefined;
  }, []);

  const reschedule = useCallback(() => {
    clearTimers();
    if (!enabled || document.hidden) return;

    if (hasActiveVideoPlayback()) {
      if (dimmedRef.current) setDimmed(false);
      return;
    }

    if (dimAfterMs > 0 && !dimmedRef.current) {
      dimTimerRef.current = window.setTimeout(() => {
        if (!document.hidden && !hasActiveVideoPlayback()) {
          setDimmed(true);
        }
      }, dimAfterMs);
    }
  }, [clearTimers, dimAfterMs, enabled]);

  const wakeFromDim = useCallback(() => {
    dimmedRef.current = false;
    setDimmed(false);
    reschedule();
  }, [reschedule]);

  useEffect(() => {
    if (!enabled) {
      clearTimers();
      clearRootOledState();
      setDimmed(false);
      return;
    }

    const root = document.documentElement;
    root.dataset.oledGuard = "on";
    let shiftIdx = 0;
    const applyShift = (idx: number) => {
      const [x, y] = SHIFT_PATH[idx % SHIFT_PATH.length];
      root.style.setProperty("--oled-shift-x", `${x}px`);
      root.style.setProperty("--oled-shift-y", `${y}px`);
    };
    applyShift(0);

    const shiftInterval = window.setInterval(() => {
      if (document.hidden || prefersReducedMotion()) return;
      shiftIdx = (shiftIdx + 1) % SHIFT_PATH.length;
      applyShift(shiftIdx);
    }, PIXEL_SHIFT_MS);

    const onActivity = () => {
      if (dimmedRef.current) return;
      reschedule();
    };
    const onPointerMove = () => {
      if (dimmedRef.current) return;
      const now = Date.now();
      if (now - lastMoveRef.current < POINTER_MOVE_THROTTLE_MS) return;
      lastMoveRef.current = now;
      reschedule();
    };
    const onMediaChange = () => {
      reschedule();
    };
    const onVisibility = () => {
      if (document.hidden) {
        clearTimers();
      } else {
        reschedule();
      }
    };

    window.addEventListener("pointerdown", onActivity, { passive: true, capture: true });
    window.addEventListener("touchstart", onActivity, { passive: true, capture: true });
    window.addEventListener("keydown", onActivity, { passive: true, capture: true });
    window.addEventListener("wheel", onActivity, { passive: true, capture: true });
    window.addEventListener("scroll", onActivity, { passive: true, capture: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("play", onMediaChange, true);
    document.addEventListener("playing", onMediaChange, true);
    document.addEventListener("pause", onMediaChange, true);
    document.addEventListener("ended", onMediaChange, true);
    document.addEventListener("visibilitychange", onVisibility);

    reschedule();

    return () => {
      window.clearInterval(shiftInterval);
      clearTimers();
      window.removeEventListener("pointerdown", onActivity, true);
      window.removeEventListener("touchstart", onActivity, true);
      window.removeEventListener("keydown", onActivity, true);
      window.removeEventListener("wheel", onActivity, true);
      window.removeEventListener("scroll", onActivity, true);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("play", onMediaChange, true);
      document.removeEventListener("playing", onMediaChange, true);
      document.removeEventListener("pause", onMediaChange, true);
      document.removeEventListener("ended", onMediaChange, true);
      document.removeEventListener("visibilitychange", onVisibility);
      clearRootOledState();
    };
  }, [clearTimers, enabled, reschedule]);

  // While dimmed, intercept the first key press (including TV remote / Escape) to wake cleanly.
  useEffect(() => {
    if (!dimmed) return;
    const onWakeKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      wakeFromDim();
    };
    window.addEventListener("keydown", onWakeKey, true);
    const drift = window.setInterval(() => {
      setHintIdx((prev) => (prev + 1) % HINT_POSITIONS.length);
    }, HINT_DRIFT_MS);
    return () => {
      window.removeEventListener("keydown", onWakeKey, true);
      window.clearInterval(drift);
    };
  }, [dimmed, wakeFromDim]);

  if (!enabled || !dimmed) return null;
  const [leftPct, topPct] = HINT_POSITIONS[hintIdx % HINT_POSITIONS.length];
  const title = edition === "tv" ? "OLED 防烧屏保护中" : tr("OLED 防烧屏保护中");
  const hint = edition === "tv" ? "按任意键唤醒" : tr("轻触或按任意键唤醒");

  return (
    <div
      role="presentation"
      data-oled-dim-curtain="true"
      className="oled-dim-curtain"
      onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); wakeFromDim(); }}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
    >
      <div className="oled-dim-hint" style={{ left: `${leftPct}%`, top: `${topPct}%` }}>
        <span>{title}</span>
        <small>{hint}</small>
      </div>
    </div>
  );
}
