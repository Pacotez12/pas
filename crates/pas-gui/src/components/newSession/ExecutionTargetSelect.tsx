import { useEffect, useRef } from "react";
import { CaretDown, Check, Desktop, HardDrives } from "@phosphor-icons/react";
import { es } from "../../i18n/es";
import type { ExecutionTarget } from "../../state/newSession";

interface ExecutionTargetSelectProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targets: ExecutionTarget[];
  selectedHostId: string | null;
  onSelectHostId: (hostId: string | null) => void;
  label?: string;
  labelId?: string;
}

export function ExecutionTargetSelect({
  open,
  onOpenChange,
  targets,
  selectedHostId,
  onSelectHostId,
  label = es.newSessionDialog.runInLabel,
  labelId = "ns-run-in-label",
}: ExecutionTargetSelectProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const selected =
    targets.find((t) => t.id === selectedHostId) ?? targets[0];

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        onOpenChange(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [open, onOpenChange]);

  return (
    <div className="pas-ns-field" ref={wrapRef}>
      <label id={labelId}>{label}</label>
      <div className="pas-select-wrap">
        <button
          type="button"
          role="combobox"
          aria-labelledby={labelId}
          aria-expanded={open}
          aria-haspopup="listbox"
          className="pas-ns-fld"
          onClick={() => onOpenChange(!open)}
        >
          {selected.kind === "local" ? (
            <Desktop size={15} className="pas-ns-ico" aria-hidden="true" />
          ) : (
            <HardDrives size={15} className="pas-ns-ico" aria-hidden="true" />
          )}
          <span className="pas-ns-fld-val">{selected.label}</span>
          <CaretDown size={15} className="pas-ns-caret" aria-hidden="true" />
        </button>

        {open && (
          <div className="pas-ns-popover" role="listbox" aria-labelledby={labelId}>
            <div className="pas-ns-pop-scroll">
              {targets.map((target) => {
                const isSelected = target.id === selectedHostId;
                return (
                  <button
                    key={target.id ?? "local"}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={!target.enabled}
                    title={target.disabledReason}
                    className={`pas-ns-it${isSelected ? " is-hov" : ""}${!target.enabled ? " is-disabled" : ""}`}
                    onClick={() => {
                      if (!target.enabled) return;
                      onSelectHostId(target.id);
                      onOpenChange(false);
                    }}
                  >
                    {target.kind === "local" ? (
                      <Desktop size={15} aria-hidden="true" />
                    ) : (
                      <HardDrives size={15} aria-hidden="true" />
                    )}
                    <span className="pas-ns-it-name">{target.label}</span>
                    {isSelected && (
                      <Check size={15} className="pas-ns-it-chk" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
