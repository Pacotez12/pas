import type { RecurringRun } from "../../api/pas";
import { runDots } from "../../state/recurring";

export function RunDots({ runs }: { runs: readonly RecurringRun[] }) {
  const dots = runDots(runs, 14);
  return (
    <span className="rec-dots" aria-label="Últimas 14 corridas">
      {dots.map((dot, index) => (
        <i
          key={index}
          data-testid="run-dot"
          data-tone={dot.tone}
          className={`rec-dot is-${dot.tone}`}
          title={dot.title}
          aria-label={dot.title}
        />
      ))}
    </span>
  );
}
