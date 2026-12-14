import { CaretDown, CaretUp, MagnifyingGlass, X } from "@phosphor-icons/react";
import { useEffect, useRef } from "react";
import { es } from "../i18n/es";
import type { ChatFindWho } from "../state/chatFind";

export interface FindBarProps {
  query: string;
  count: number;
  current: number;
  who?: ChatFindWho;
  agentName?: string;
  label?: string;
  showFilters?: boolean;
  searching?: boolean;
  focusTick?: number;
  onQuery: (query: string) => void;
  onWho?: (who: ChatFindWho) => void;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
}

export function FindBar({
  query,
  count,
  current,
  who = "any",
  agentName = es.chat.findBar.fallbackAgent,
  label = es.chat.findBar.label,
  showFilters = true,
  searching = false,
  focusTick = 0,
  onQuery,
  onWho,
  onNext,
  onPrevious,
  onClose,
}: FindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusTick]);

  const trimmed = query.trim();
  const hasNoResults = Boolean(trimmed) && count === 0 && !searching;
  const countLabel = !trimmed
    ? ""
    : count > 0
      ? es.chat.findBar.progress(Math.min(current + 1, count), count)
      : !searching
        ? es.chat.findBar.progress(0, 0)
        : "";

  const filters: Array<{ value: ChatFindWho; label: string }> = [
    { value: "any", label: es.chat.findBar.all },
    { value: "user", label: es.chat.findBar.user },
    { value: "agent", label: agentName },
    { value: "tool", label: es.chat.findBar.tools },
  ];

  return (
    <div className="pas-find-bar" role="search" aria-label={label}>
      <div className="pas-find-row">
        <div className="pas-find-q">
          <MagnifyingGlass size={16} className="pas-find-ico" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (e.shiftKey) onPrevious();
                else onNext();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
              }
            }}
            placeholder={label}
            aria-label={label}
          />
        </div>

        {showFilters && onWho && (
          <div className="pas-find-chips" role="radiogroup" aria-label={es.chat.findBar.filterLabel}>
            {filters.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={who === opt.value}
                className={`pas-find-chip${who === opt.value ? " is-on" : ""}`}
                onClick={() => onWho(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}

        <span className="pas-find-count" aria-live="polite">
          {countLabel}
        </span>

        <div className="pas-find-acts">
          <button
            type="button"
            className="pas-find-btn"
            onClick={onPrevious}
            aria-label={es.chat.findBar.previous}
            disabled={count === 0}
          >
            <CaretUp size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pas-find-btn"
            onClick={onNext}
            aria-label={es.chat.findBar.next}
            disabled={count === 0}
          >
            <CaretDown size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pas-find-btn"
            onClick={onClose}
            aria-label={es.chat.findBar.close}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      {hasNoResults && (
        <div className="pas-find-empty" role="status">
          {es.chat.findBar.empty(trimmed)}
        </div>
      )}
    </div>
  );
}
