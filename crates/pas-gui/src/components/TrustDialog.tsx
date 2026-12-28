import { useEffect, useRef } from "react";
import type { AgentKind } from "../api/pas";
import { es } from "../i18n/es";

export function TrustDialog({
  project,
  agent,
  onChoice,
}: {
  project: string;
  agent: AgentKind;
  onChoice: (granted: boolean) => void;
}) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const onChoiceRef = useRef(onChoice);
  onChoiceRef.current = onChoice;
  const label = agent === "agy" ? "agy" : agent === "codex" ? "Codex" : "Claude";

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onChoiceRef.current(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <div className="pas-dialog-backdrop" role="presentation">
      <section
        className="pas-dialog-card pas-trust-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trust-title"
      >
        <h2 id="trust-title">{es.trustDialog.title(label)}</h2>
        <p className="pas-trust-path">{project}</p>
        <p className="pas-trust-body">{es.trustDialog.body}</p>
        <div className="pas-dialog-actions">
          <button
            ref={cancelRef}
            type="button"
            className="pas-btn"
            onClick={() => onChoiceRef.current(false)}
          >
            {es.trustDialog.cancel}
          </button>
          <button
            type="button"
            className="pas-btn-primary"
            onClick={() => onChoiceRef.current(true)}
          >
            {es.trustDialog.confirm}
          </button>
        </div>
      </section>
    </div>
  );
}
