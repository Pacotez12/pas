import type { AgentKind } from "../api/pas";
export function TrustDialog({ project, agent, onChoice }: { project: string; agent: AgentKind; onChoice: (granted: boolean) => void }) {
  const label = agent === "agy" ? "agy" : agent === "codex" ? "Codex" : "Claude";
  return (
    <div className="pas-dialog-backdrop" role="presentation">
      <section
        className="pas-dialog-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trust-title"
      >
        <h2 id="trust-title">
          ¿Marcar {project} y sus worktrees como confiables para {label}?
        </h2>
        <p>
          Así el agente no frena la primera vez con su pregunta de confianza, y
          pas puede mandarle texto apenas abre.
        </p>
        <div className="pas-dialog-actions">
          <button type="button" className="pas-btn" onClick={() => onChoice(false)}>
            Ahora no
          </button>
          <button type="button" className="pas-btn-primary" onClick={() => onChoice(true)}>
            Marcar como confiable
          </button>
        </div>
      </section>
    </div>
  );
}
