import type { SetupState, SetupTrustRequired } from "../api/pas";

export function formatSecs(secs: number | undefined | null): string {
  if (secs == null || Number.isNaN(secs)) return "";
  if (secs < 1) {
    return `${secs.toFixed(1).replace(".", ",")} s`;
  }
  const rounded = Math.round(secs);
  if (rounded < 60) {
    return `${rounded} s`;
  }
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return `${mins} min ${String(rem).padStart(2, "0")} s`;
}

export function stepLabel(state: SetupState): string {
  if (state.error_message) {
    return "No pude leer la configuración";
  }
  if (state.failed_message) {
    return `Falló: ${state.failed_message}`;
  }
  if (state.finished) {
    return "Listo";
  }
  return "Preparando entorno";
}

export function canConvertOrcaYaml(info: {
  has_orca_yaml: boolean;
  has_pas_toml: boolean;
}): boolean {
  return info.has_orca_yaml && !info.has_pas_toml;
}

export function trustCommandList(trust: SetupTrustRequired | null | undefined): string[] {
  return trust?.commands ?? [];
}
