import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

export interface MenuAnchor {
  x: number;
  y: number;
  focusFirst?: boolean;
}

export interface MenuPosition {
  left: number;
  top: number;
}

export type ContextMenuEntry =
  | {
      kind: "item";
      id: string;
      label: string;
      icon?: ReactNode;
      shortcut?: string;
      disabled?: boolean;
      className?: string;
      onSelect: () => void;
    }
  | { kind: "separator" }
  | { kind: "info"; text: string };

export function clampMenuPosition(
  anchor: { x: number; y: number },
  menuSize: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): MenuPosition {
  const maxLeft = Math.max(margin, viewport.width - menuSize.width - margin);
  const maxTop = Math.max(margin, viewport.height - menuSize.height - margin);
  return {
    left: Math.max(margin, Math.min(anchor.x, maxLeft)),
    top: Math.max(margin, Math.min(anchor.y, maxTop)),
  };
}

function isEnabledItem(entry: ContextMenuEntry | undefined): boolean {
  return entry?.kind === "item" && !entry.disabled;
}

export function firstEnabledMenuIndex(entries: readonly ContextMenuEntry[]): number {
  for (let i = 0; i < entries.length; i += 1) {
    if (isEnabledItem(entries[i])) return i;
  }
  return -1;
}

export function lastEnabledMenuIndex(entries: readonly ContextMenuEntry[]): number {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (isEnabledItem(entries[i])) return i;
  }
  return -1;
}

export function nextEnabledMenuIndex(
  entries: readonly ContextMenuEntry[],
  currentIndex: number,
  direction: 1 | -1,
): number {
  const len = entries.length;
  if (len === 0) return -1;
  if (currentIndex < 0 || currentIndex >= len) {
    return direction === 1 ? firstEnabledMenuIndex(entries) : lastEnabledMenuIndex(entries);
  }
  for (let step = 1; step <= len; step += 1) {
    const idx = (currentIndex + direction * step + len) % len;
    if (isEnabledItem(entries[idx])) return idx;
  }
  return -1;
}

interface ContextMenuProps {
  anchor: MenuAnchor | null;
  entries: readonly ContextMenuEntry[];
  className?: string;
  ariaLabel?: string;
  onClose: () => void;
  onEscape?: () => void;
}

function initialPosition(anchor: MenuAnchor): MenuPosition {
  if (typeof window === "undefined") {
    return { left: anchor.x, top: anchor.y };
  }
  return clampMenuPosition(
    anchor,
    { width: 250, height: 220 },
    { width: window.innerWidth, height: window.innerHeight },
  );
}

export function ContextMenu({
  anchor,
  entries,
  className,
  ariaLabel,
  onClose,
  onEscape,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [position, setPosition] = useState<MenuPosition>(() =>
    anchor ? initialPosition(anchor) : { left: 8, top: 8 },
  );

  useLayoutEffect(() => {
    if (!anchor) return;
    const measure = () => {
      const el = menuRef.current;
      if (!el || typeof window === "undefined") return;
      const rect = el.getBoundingClientRect();
      const next = clampMenuPosition(
        anchor,
        {
          width: rect.width || el.offsetWidth || 250,
          height: rect.height || el.offsetHeight || 220,
        },
        { width: window.innerWidth, height: window.innerHeight },
      );
      setPosition((prev) =>
        prev.left === next.left && prev.top === next.top ? prev : next,
      );
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [anchor, entries.length]);

  useEffect(() => {
    if (!anchor) return;
    if (anchor.focusFirst) {
      const first = firstEnabledMenuIndex(entries);
      if (first >= 0) {
        itemRefs.current[first]?.focus({ preventScroll: true });
        return;
      }
    }
    menuRef.current?.focus({ preventScroll: true });
  }, [anchor]);

  useEffect(() => {
    if (!anchor) return;
    const onOutsideMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onClose();
    };
    const onWindowBlur = () => onClose();
    window.addEventListener("mousedown", onOutsideMouseDown);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("mousedown", onOutsideMouseDown);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [anchor, onClose]);

  if (!anchor) return null;

  const focusIndex = (idx: number) => {
    if (idx >= 0) itemRefs.current[idx]?.focus({ preventScroll: true });
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const currentIndex = itemRefs.current.findIndex(
      (btn) => btn !== null && btn === document.activeElement,
    );
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      focusIndex(nextEnabledMenuIndex(entries, currentIndex, 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      focusIndex(nextEnabledMenuIndex(entries, currentIndex, -1));
    } else if (event.key === "Home") {
      event.preventDefault();
      event.stopPropagation();
      focusIndex(firstEnabledMenuIndex(entries));
    } else if (event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      focusIndex(lastEnabledMenuIndex(entries));
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      onEscape?.();
    } else if (event.key === "Tab") {
      onClose();
    }
  };

  return (
    <div
      ref={menuRef}
      className={className ? `pas-menu ${className}` : "pas-menu"}
      role="menu"
      aria-label={ariaLabel}
      tabIndex={-1}
      style={{ left: position.left, top: position.top }}
      onMouseDown={(event) => event.stopPropagation()}
      onKeyDown={handleKeyDown}
    >
      {entries.map((entry, idx) => {
        if (entry.kind === "separator") {
          return <div key={`sep-${idx}`} className="pas-menu-sep" role="separator" />;
        }
        if (entry.kind === "info") {
          return (
            <div key={`info-${idx}`} className="pas-menu-info">
              {entry.text}
            </div>
          );
        }
        return (
          <button
            key={entry.id}
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            type="button"
            role="menuitem"
            className={entry.className ? `pas-menu-item ${entry.className}` : "pas-menu-item"}
            disabled={entry.disabled}
            onClick={() => {
              if (entry.disabled) return;
              onClose();
              entry.onSelect();
            }}
          >
            {entry.icon}
            <span>{entry.label}</span>
            {entry.shortcut && (
              <span className="pas-menu-shortcut">{entry.shortcut}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
