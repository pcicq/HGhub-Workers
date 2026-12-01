import { useId, type CSSProperties } from "react";
import { tr } from "../../shared/i18n";
import { useStore } from "../../shared/model/store";
import { Button, Input, SegmentedControl } from "../../shared/ui/ios/controls";
import { ICompress } from "../../shared/ui/icons";

const DELAYS = [0, 3, 5, 10] as const;

export default function IdleControlsSetting() {
  const id = useId();
  const { fsIdleSecs, setFsIdleSecs, idleControlsTransparency, setIdleControlsTransparency } = useStore();
  return <div className="ios-settings-row flex-wrap">
    <span className="ios-setting-icon" aria-hidden="true"><ICompress size={16} /></span>
    <div className="flex-1 text-[14px] text-on">{tr("闲置时自动隐藏控件")}</div>
    <SegmentedControl className="w-full" aria-label={tr("闲置时自动隐藏控件")}
      activeIndex={DELAYS.findIndex(secs => secs === fsIdleSecs)}>
      {DELAYS.map(secs => <Button key={secs} type="button" aria-pressed={fsIdleSecs === secs}
        onClick={() => setFsIdleSecs(secs)}>{secs === 0 ? tr("关") : tr("{0}秒", secs)}</Button>)}
    </SegmentedControl>
    {fsIdleSecs > 0 && <div className="ios-settings-slider">
      <div className="ios-settings-slider-heading">
        <label htmlFor={id}>{tr("淡化透明度")}</label>
        <span aria-hidden="true">{idleControlsTransparency}%</span>
      </div>
      <Input id={id} type="range" min={10} max={90} step={1} value={idleControlsTransparency}
        aria-valuetext={`${idleControlsTransparency}%`}
        onChange={event => setIdleControlsTransparency(event.currentTarget.valueAsNumber)}
        className="ios-settings-range"
        style={{ "--settings-range-fill": `${(idleControlsTransparency - 10) * 100 / 80}%` } as CSSProperties} />
    </div>}
  </div>;
}
