export type GreetingText = "Buen día." | "Buenas tardes." | "Buenas noches.";

/** Saludo según la hora local del día para la pantalla de bienvenida. */
export function greetingFor(date: Date = new Date()): GreetingText {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return "Buen día.";
  if (hour >= 12 && hour < 20) return "Buenas tardes.";
  return "Buenas noches.";
}

/** Subtítulo de la bienvenida: pendientes de atención y sesiones trabajando. */
export function welcomeSubtitle(needsCount: number, workingCount: number): string {
  const lead =
    needsCount === 0
      ? "Nada te necesita por ahora."
      : needsCount === 1
        ? "1 sesión te necesita."
        : `${needsCount} sesiones te necesitan.`;
  if (workingCount <= 0) return lead;
  const tail =
    workingCount === 1
      ? "1 sesión sigue trabajando."
      : `${workingCount} sesiones siguen trabajando.`;
  return `${lead} ${tail}`;
}
