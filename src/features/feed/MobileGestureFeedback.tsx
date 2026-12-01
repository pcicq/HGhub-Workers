import { tr } from "../../shared/i18n";
import { IChevronUp, IChevR, ILockF } from "../../shared/ui/icons";
import { Button } from "../../shared/ui/ios/controls";
import { HOLD_SPEED_STEPS, type MobileGestureCue } from "./mobileHold";

export default function MobileGestureFeedback({ cue, lockedRate, onUnlock }: {
  cue: MobileGestureCue | null;
  lockedRate: number;
  onUnlock: () => void;
}) {
  const jumpLabel = cue?.kind === "jump" && (cue.seconds > 0
    ? (cue.zone === "left" ? tr("后退 {0} 秒", cue.seconds) : tr("前进 {0} 秒", cue.seconds))
    : (cue.zone === "left" ? tr("已到开头") : tr("已到末尾")));
  return <>
    {cue?.kind === "jump" && <div className="mobile-gesture-cue" data-side={cue.zone} role="status">
      <IChevR size={16} className={cue.zone === "left" ? "rotate-180" : ""} />
      <span>{jumpLabel}</span>
    </div>}
    {(cue?.kind === "fast" || lockedRate > 0) && <div className="mobile-speed-hud">
      {cue?.kind === "fast" ? (
        <div data-speed-lock-target data-armed={cue.armed} className="mobile-speed-pill" role="status"
          aria-label={`${tr("临时 {0} 倍速", cue.rate)} · ${cue.armed ? tr("松手锁定") : tr("上滑锁定")}`}>
          {!cue.armed && <IChevR size={14} className={`rotate-180 ${cue.rate <= HOLD_SPEED_STEPS[0] ? "opacity-30" : ""}`} />}
          <span className="mobile-speed-pick">{cue.rate}×</span>
          {!cue.armed && <IChevR size={14} className={cue.rate >= HOLD_SPEED_STEPS[HOLD_SPEED_STEPS.length - 1] ? "opacity-30" : ""} />}
          <span className="mobile-speed-lock-caption">
            {cue.armed ? <ILockF size={14} /> : <IChevronUp size={14} />}
            {cue.armed ? tr("松手锁定") : tr("上滑锁定")}
          </span>
        </div>
      ) : (
        <Button data-speed-lock-active className="mobile-speed-pill mobile-speed-lock-active mobile-idle-chrome"
          aria-label={tr("解除倍速锁定")} onClick={onUnlock}>
          <ILockF size={15} /><span className="mobile-speed-pick">{lockedRate}×</span>
        </Button>
      )}
    </div>}
  </>;
}
