export const HOLD_DELAY_MS = 280;
export const DOUBLE_TAP_MS = 230;
export const TAP_JUMP_SECS = 10;
export const HOLD_SPEED_STEPS = [1.5, 2, 2.5, 3] as const;
const HOLD_SPEED_NOTCH_PX = 28;
const SPEED_REVERSAL_SLOP_PX = 6;
const LOCK_APPROACH_PX = 22;
const LOCK_RETREAT_PX = 14;
const LOCK_APPROACH_SIDE_PX = 88;
const LOCK_ZONE_FRACTION = .36;
const LOCK_IN_ZONE_TRAVEL_PX = 8;
export const SIDE_ZONE_FRACTION = 0.30;
export type GestureZone = "left" | "center" | "right";
export type MobileGestureCue =
  | { kind: "jump"; zone: "left" | "right"; seconds: number }
  | { kind: "fast"; rate: number; armed: boolean };
export type SpeedHold = {
  step: number;
  anchorX: number;
  extremeX: number;
  direction: -1 | 0 | 1;
  laneX: number;
  laneY: number;
  lowPoint: { x: number; y: number };
  approachingLock: boolean;
  armed: boolean;
};

export type HoldRotation = 0 | 90;
export type HoldRect = { left: number; top: number; width: number; height: number };

/** Invert the CSS-rotated landscape stage; native landscape is already in player coordinates. */
export type HoldPoint = { x: number; y: number; width: number; height: number };

export function getHoldPoint(clientX: number, clientY: number, rect: HoldRect, rotation: HoldRotation = 0): HoldPoint {
  return rotation === 90
    ? { x: clientY - rect.top, y: rect.left + rect.width - clientX, width: rect.height, height: rect.width }
    : { x: clientX - rect.left, y: clientY - rect.top, width: rect.width, height: rect.height };
}

export function getGestureZone(x: number, width: number): GestureZone {
  if (!Number.isFinite(x) || !Number.isFinite(width) || width <= 0) return "center";
  const position = x / width;
  return position < SIDE_ZONE_FRACTION ? "left" : position > 1 - SIDE_ZONE_FRACTION ? "right" : "center";
}

export function clampGestureSeek(time: number, duration: number) {
  // The player treats the last 0.3s as an ended fallback; side taps must not directly trigger it.
  return Math.max(0, Math.min(duration - 0.4, time));
}

export function startSpeedHold(point: HoldPoint, baseRate: number): SpeedHold {
  return {
    step: baseRate >= 2 ? 2 : 1,
    anchorX: point.x,
    extremeX: point.x,
    direction: 0,
    laneX: point.x,
    laneY: point.y,
    lowPoint: { x: point.x, y: point.y },
    approachingLock: false,
    armed: false,
  };
}

function trackSpeedDetent(hold: SpeedHold, x: number) {
  let { anchorX, extremeX, direction } = hold;
  const fromExtreme = x - extremeX;
  // Small jitter keeps the current direction; a real turn counts from the peak, not the old detent.
  if (Math.abs(fromExtreme) >= SPEED_REVERSAL_SLOP_PX && Math.sign(fromExtreme) !== direction) {
    anchorX = extremeX;
    direction = fromExtreme > 0 ? 1 : -1;
  }
  if ((x - extremeX) * direction > 0) extremeX = x;
  const notches = Math.trunc((x - anchorX) / HOLD_SPEED_NOTCH_PX);
  const maxStep = HOLD_SPEED_STEPS.length - 1;
  const step = Math.max(0, Math.min(maxStep, hold.step + notches));
  const atEnd = direction === 1 && step === maxStep || direction === -1 && step === 0;
  return { step, anchorX: atEnd ? extremeX : anchorX + (step - hold.step) * HOLD_SPEED_NOTCH_PX, extremeX, direction };
}

export function moveSpeedHold(hold: SpeedHold, point: HoldPoint): SpeedHold {
  const boundary = point.height * LOCK_ZONE_FRACTION;
  const inUpperZone = point.width > 0 && point.height > 0 && point.x >= 0 && point.x <= point.width
    && point.y >= 0 && point.y <= boundary;
  const lowPoint = point.y > hold.lowPoint.y ? { x: point.x, y: point.y } : hold.lowPoint;
  const upFromLow = lowPoint.y - point.y;
  // Entry from below works across the full width. A hold begun inside still needs an upward gesture.
  const armed = inUpperZone && (hold.armed || lowPoint.y > boundary
    || (upFromLow >= LOCK_IN_ZONE_TRAVEL_PX && upFromLow >= Math.abs(point.x - lowPoint.x) * 1.2));
  const dx = point.x - hold.laneX;
  const rise = hold.laneY - point.y;
  const approachingLock = armed || (!hold.armed && (hold.approachingLock
    ? rise >= LOCK_RETREAT_PX && Math.abs(dx) <= LOCK_APPROACH_SIDE_PX
    : rise >= LOCK_APPROACH_PX && rise >= Math.abs(dx) * 1.2));
  if (approachingLock) {
    // An upward approach freezes the selected rate but never changes the area's geometry.
    return hold.approachingLock && armed === hold.armed && lowPoint === hold.lowPoint
      ? hold : { ...hold, lowPoint, approachingLock: true, armed };
  }

  // A retreat cancels the lock and starts a fresh horizontal move.
  const tuning = hold.approachingLock
    ? { step: hold.step, anchorX: point.x, extremeX: point.x, direction: 0 as const }
    : trackSpeedDetent(hold, point.x);
  const steer = hold.approachingLock || (Math.abs(dx) >= 12 && (rise <= 0 || Math.abs(dx) >= rise * .84));
  if (!steer && lowPoint === hold.lowPoint && tuning.step === hold.step && tuning.anchorX === hold.anchorX
    && tuning.extremeX === hold.extremeX && tuning.direction === hold.direction) return hold;
  return {
    ...tuning,
    laneX: steer ? point.x : hold.laneX,
    laneY: steer ? point.y : hold.laneY,
    // A new horizontal tuning stroke inside the zone must not count against the next straight upward stroke.
    lowPoint: steer && inUpperZone ? { x: point.x, y: point.y } : lowPoint,
    approachingLock: false,
    armed: false,
  };
}
