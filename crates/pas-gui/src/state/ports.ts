export interface ListeningPort {
  port: number;
  pid: number;
  comm: string;
  cmdline: string;
  in_block: boolean;
}

export interface PlaceKey {
  project_id: string;
  worktree_id: string | null;
  index: number;
}

export interface PlacePortsSnapshot {
  place: PlaceKey;
  block: [number, number] | null;
  listening: ListeningPort[];
}

export interface PortsGetResult {
  base: number;
  size: number;
  places: PlacePortsSnapshot[];
}

export interface PortsChangedEvent {
  project_id: string;
  places: PlacePortsSnapshot[];
}

export function filterVisiblePorts(
  listening: ListeningPort[],
  ignoredPids: ReadonlySet<number>,
): ListeningPort[] {
  return listening.filter((p) => !ignoredPids.has(p.pid));
}

export function portPillKind(port: ListeningPort): "ok" | "need" {
  return port.in_block ? "ok" : "need";
}

export function buildOutOfBlockNotice(
  port: number,
  block: [number, number] | null,
): string {
  const rangeText = block ? `${block[0]}–${block[1]}` : "sin bloque";
  return `El puerto ${port} está fuera de tu bloque (${rangeText}). Usá $PAS_PORT.`;
}

export function validatePortCfg(base: number, size: number): string | null {
  if (!Number.isInteger(base) || base < 1024 || base > 60_000) {
    return "El primer puerto tiene que estar entre 1024 y 60000.";
  }
  if (!Number.isInteger(size) || size < 2 || size > 50) {
    return "Los puertos por carpeta tienen que estar entre 2 y 50.";
  }
  return null;
}

export function buildPortVarsPreview(
  base: number,
  size: number,
  placeIndex: number,
): {
  first: string;
  second: string;
  last: string;
  lastName: string;
  range: string;
} | null {
  const start = base + placeIndex * size;
  const end = start + size - 1;
  if (end > 65_535) return null;
  return {
    first: String(start),
    second: String(start + 1),
    last: String(end),
    lastName: `PAS_PORT_${size}`,
    range: `${start}-${end}`,
  };
}
