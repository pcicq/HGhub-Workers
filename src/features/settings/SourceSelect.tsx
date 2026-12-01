import { forwardRef, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { isMobile } from "../../shared/api/api";
import { tr } from "../../shared/i18n";
import { ICheck, IChevronDown, IClose } from "../../shared/ui/icons";
import { Button } from "../../shared/ui/ios/controls";
import { Modal, Sheet } from "../../shared/ui/ios/overlays";
import "../../styles/source-select.css";

export type SourceChoice = { value: string; label: string; disabled?: boolean };
type ChoiceGroup = { label?: string; options: readonly SourceChoice[] };
type SourceSelectProps = {
  id?: string;
  label: string;
  value: string;
  groups: readonly ChoiceGroup[];
  onChange: (value: string) => void;
  className?: string;
};

function ChoiceList({ label, value, groups, onPick }: Pick<SourceSelectProps, "label" | "value" | "groups"> & {
  onPick: (value: string) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const [focusedValue, setFocusedValue] = useState(value);
  const enabled = groups.flatMap(group => group.options.filter(option => !option.disabled));
  const activeValue = enabled.find(option => option.value === focusedValue)?.value ?? enabled[0]?.value;

  useLayoutEffect(() => {
    const list = listRef.current;
    const initial = list?.querySelector<HTMLButtonElement>("[data-autofocus]");
    // The shared dialog focuses without scrolling. Reveal a selected row deep in the list.
    if (list && initial && initial.offsetTop + initial.offsetHeight > list.clientHeight) {
      list.scrollTop = initial.offsetTop + initial.offsetHeight - list.clientHeight;
    }
  }, []);

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? []);
    if (!items.length) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const last = items.length - 1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? last
      : event.key === "ArrowDown" ? Math.min(last, current + 1) : current < 0 ? last : Math.max(0, current - 1);
    items[next]?.focus();
  };

  return <div ref={listRef} role="listbox" aria-label={label} className="source-select-list" onKeyDown={moveFocus}>
    {groups.map(group => <div key={group.label ?? ""} role={group.label ? "group" : "presentation"} aria-label={group.label}>
      {group.label && <div className="source-select-group" aria-hidden="true">{group.label}</div>}
      {group.options.map(option => <Button
        key={option.value} type="button" className="source-select-option"
        role="option" aria-selected={option.value === value} disabled={option.disabled}
        tabIndex={option.value === activeValue ? 0 : -1} data-autofocus={option.value === activeValue || undefined}
        onFocus={() => setFocusedValue(option.value)} onClick={() => onPick(option.value)}
      >
        <span>{option.label}</span>
        {option.value === value && <ICheck size={18} aria-hidden="true" />}
      </Button>)}
    </div>)}
  </div>;
}

export const SourceSelect = forwardRef<HTMLButtonElement, SourceSelectProps>(function SourceSelect({
  id, label, value, groups, onChange, className = "",
}, ref) {
  const [picker, setPicker] = useState({ open: false, revision: 0 });
  const { open, revision } = picker;
  const labelId = useId();
  const valueId = useId();
  const current = groups.flatMap(group => group.options).find(option => option.value === value);
  const openPicker = () => setPicker(previous => previous.open ? previous : { open: true, revision: previous.revision + 1 });
  const close = () => setPicker(previous => previous.open ? { ...previous, open: false } : previous);
  const body = <div className="source-select-panel">
    <div className="source-select-header">
      <h2>{label}</h2>
      <Button type="button" className="ios-icon-button" onClick={close} aria-label={tr("关闭")}><IClose size={18} /></Button>
    </div>
    <ChoiceList key={revision} label={label} groups={groups} value={value} onPick={next => {
      if (next !== value) onChange(next);
      close();
    }} />
  </div>;

  return <div className={`min-w-0 ${className}`}>
    <Button ref={ref} id={id} type="button" className="ios-input source-select-trigger"
      aria-labelledby={current ? `${labelId} ${valueId}` : labelId} aria-haspopup="dialog" aria-expanded={open}
      onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        openPicker();
      }} onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          openPicker();
        }
      }}
    >
      <span id={labelId} className="sr-only">{label}</span>
      <span id={valueId} className="truncate">{current?.label ?? label}</span>
      <IChevronDown size={16} aria-hidden="true" className="text-mut" />
    </Button>
    {isMobile ? <Sheet open={open} onClose={close} label={label} avoidNativeKeyboard>{body}</Sheet>
      : <Modal open={open} onClose={close} label={label} width={360}>{body}</Modal>}
  </div>;
});
