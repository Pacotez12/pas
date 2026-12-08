import { CaretDown, CaretUp, MagnifyingGlass, X } from "@phosphor-icons/react";
import { useEffect, useRef } from "react";
import type { ChatFindWho } from "../state/chatFind";

export interface FindBarProps {
  query: string;
  count: number;
  current: number;
  who?: ChatFindWho;
  agentName?: string;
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
  agentName = "Agente",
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
      ? `${Math.min(current + 1, count)} de ${count}`
      : !searching
        ? "0 de 0"
        : "";

  const filters: Array<{ value: ChatFindWho; label: string }> = [
    { value: "any", label: "Todo" },
    { value: "user", label: "Vos" },
    { value: "agent", label: agentName },
    { value: "tool", label: "Herramientas" },
  ];

  return (
    <div className="pas-find-bar" role="search" aria-label="Buscar en la conversación">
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
            placeholder="Buscar en la conversación"
            aria-label="Buscar en la conversación"
          />
        </div>

        {showFilters && onWho && (
          <div className="pas-find-chips" role="radiogroup" aria-label="Filtrar por autor">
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
            aria-label="Resultado anterior"
            disabled={count === 0}
          >
            <CaretUp size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pas-find-btn"
            onClick={onNext}
            aria-label="Siguiente resultado"
            disabled={count === 0}
          >
            <CaretDown size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pas-find-btn"
            onClick={onClose}
            aria-label="Cerrar búsqueda"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      {hasNoResults && (
        <div className="pas-find-empty" role="status">
          No aparece «{trimmed}» en esta sesión.
        </div>
      )}
    </div>
  );
}
