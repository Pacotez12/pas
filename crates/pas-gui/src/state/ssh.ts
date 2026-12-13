import type { AccountInfo, AgentKind, ProjectInfo, Quota, SessionInfo, SessionState } from "../api/pas";
import type { StateIconName } from "../components/SessionStateIndicator";

export interface RemoteAgentAvailability {
  claude: boolean;
  codex: boolean;
  agy: boolean;
}

export interface RemoteProbeResult {
  os: string;
  arch: string;
  supported: boolean;
  free_bytes: number;
  local_version: string;
  remote_version: string | null;
  installed: boolean;
  up_to_date: boolean;
  install_dir: string;
  binary_size_bytes: number | null;
  agents: RemoteAgentAvailability;
  live_sessions: number;
}

export interface RemoteDirEntry {
  name: string;
  path: string;
  is_git: boolean;
}

export interface RemoteDirListResult {
  home: string;
  path: string;
  parent: string | null;
  dirs: RemoteDirEntry[];
}

export interface RemoteHostRuntimeData {
  connected: boolean;
  probe: RemoteProbeResult | null;
  agents: RemoteAgentAvailability | null;
  projects: ProjectInfo[];
  sessions: SessionInfo[];
  accounts: AccountInfo[];
  quotasByAccountId: Map<string, Quota | null>;
}

export interface RemoteQuotaItem {
  key: string;
  hostId: string;
  hostName: string;
  account: AccountInfo;
  quota: Quota | null;
}

export type SshHostSource = "config" | "manual";

export type SshHostState =
  | { state: "disconnected" }
  | { state: "connecting" }
  | { state: "connected" }
  | { state: "reconnecting"; attempt: number; retry_in_secs: number }
  | { state: "auth_failed"; message: string }
  | { state: "reconnect_failed"; message: string }
  | { state: "error"; message: string };

export type SshTunnelState =
  | { state: "stopped" }
  | { state: "active" }
  | { state: "error"; message: string };

export interface SshTunnelView {
  id: string;
  local_port: number;
  remote_host: string;
  remote_port: number;
  is_web: boolean;
  enabled: boolean;
  state: SshTunnelState;
  open_url?: string | null;
}

export interface SshHostView {
  id: string;
  name: string;
  source: SshHostSource;
  alias?: string | null;
  hostname: string;
  user: string;
  port: number;
  pre_connect?: string | null;
  config_error?: string | null;
  state: SshHostState;
  tunnels: SshTunnelView[];
  terminal_session_ids: string[];
}

export type SshPromptKind =
  | "Password"
  | "Passphrase"
  | "HostKeyNew"
  | "HostKeyChanged"
  | "Otp";

export interface SshPromptEvent {
  request_id: string;
  host: string;
  text: string;
  kind: SshPromptKind;
}

export interface SshStateEvent {
  id: string;
  state: SshHostState;
}

export interface SshTunnelsEvent {
  host_id: string;
}

export interface SshHostAddParams {
  name?: string | null;
  hostname: string;
  user?: string;
  port?: number;
  pre_connect?: string | null;
}

export interface SshHostUpdateParams {
  id: string;
  name?: string;
  hostname?: string;
  user?: string;
  port?: number;
  pre_connect?: string | null;
}

export interface SshTunnelAddParams {
  host_id: string;
  local_port: number;
  remote_host?: string;
  remote_port: number;
  is_web?: boolean;
  enabled?: boolean;
}

export interface SshUploadResult {
  remote_path: string;
  bytes: number;
}

export interface SshPromptModel {
  input: "secret" | "code" | null;
  primary: string;
  secondary: string;
  focus: "input" | "primary" | "secondary";
  danger: boolean;
}

export const SSH_RECONNECT_STEPS = [
  "1 s",
  "2 s",
  "4 s",
  "8 s",
  "16 s",
  "30 s",
  "30 s × 10",
] as const;

export function sshStateLabel(s: SshHostState): string {
  switch (s.state) {
    case "disconnected":
      return "sin conectar";
    case "connecting":
      return "conectando";
    case "connected":
      return "conectado";
    case "reconnecting":
      return "reconectando";
    case "auth_failed":
      return "falló la autenticación";
    case "reconnect_failed":
      return "no se pudo reconectar";
    case "error":
      return "error";
  }
}

export function sshStateIcon(s: SshHostState): StateIconName | null {
  switch (s.state) {
    case "connecting":
    case "reconnecting":
      return "running";
    case "connected":
      return "done";
    case "auth_failed":
    case "reconnect_failed":
      return "waiting";
    case "error":
      return "failed";
    case "disconnected":
      return null;
  }
}

export function sshHostToSessionState(s: SshHostState): SessionState | undefined {
  switch (s.state) {
    case "connecting":
    case "reconnecting":
      return { state: "running" };
    case "connected":
      return { state: "exited", code: 0 };
    case "auth_failed":
    case "reconnect_failed":
      return { state: "waiting" };
    case "error":
      return { state: "exited", code: 1 };
    case "disconnected":
      return undefined;
  }
}

export function sshTunnelToSessionState(s: SshTunnelState): SessionState | undefined {
  switch (s.state) {
    case "active":
      return { state: "exited", code: 0 };
    case "error":
      return { state: "exited", code: 1 };
    case "stopped":
      return undefined;
  }
}

export function sshTunnelStateLabel(s: SshTunnelState): string {
  switch (s.state) {
    case "active":
      return "activo";
    case "stopped":
      return "detenido";
    case "error":
      return "error";
  }
}

export function sshRetryText(s: SshHostState): string | null {
  if (s.state !== "reconnecting") return null;
  return `Reintento ${s.attempt} en ${s.retry_in_secs} s`;
}

export function sshLadderIndex(attempt: number): number {
  if (attempt <= 1) return 0;
  if (attempt <= 5) return attempt - 1;
  if (attempt === 6) return 5;
  return 6;
}

export function sshPromptModel(kind: SshPromptKind): SshPromptModel {
  switch (kind) {
    case "Password":
    case "Passphrase":
      return {
        input: "secret",
        primary: "Conectar",
        secondary: "Cancelar",
        focus: "input",
        danger: false,
      };
    case "Otp":
      return {
        input: "code",
        primary: "Conectar",
        secondary: "Cancelar",
        focus: "input",
        danger: false,
      };
    case "HostKeyNew":
      return {
        input: null,
        primary: "Conectar y recordar",
        secondary: "Cancelar",
        focus: "primary",
        danger: false,
      };
    case "HostKeyChanged":
      return {
        input: null,
        primary: "No conectar",
        secondary: "Confío, reemplazar la clave",
        focus: "primary",
        danger: true,
      };
  }
}

export function sshHostSubtitle(host: Pick<SshHostView, "user" | "hostname" | "port">): string {
  const userPart = host.user ? `${host.user}@` : "";
  const portPart = host.port && host.port !== 22 ? `:${host.port}` : "";
  return `${userPart}${host.hostname}${portPart}`;
}

export function sshTunnelMapping(
  tunnel: Pick<SshTunnelView, "local_port" | "remote_host" | "remote_port">,
): string {
  const remote =
    tunnel.remote_host === "127.0.0.1" || tunnel.remote_host === "localhost"
      ? `:${tunnel.remote_port}`
      : `${tunnel.remote_host}:${tunnel.remote_port}`;
  return `:${tunnel.local_port} → ${remote}`;
}

export function parseHostKeyFingerprints(text: string): string[] {
  const matches = text.match(/(?:SHA256:[A-Za-z0-9+/=]+|MD5:[0-9a-f:]+)/g);
  if (!matches) return [];
  return Array.from(new Set(matches));
}

export function sshErrorMessage(err: unknown, fallbackAction = "completar la acción"): string {
  const raw = String(err ?? "").trim();
  const clean = raw.replace(/^Error:\s*/i, "").trim();
  if (!clean) {
    return `No pude ${fallbackAction}. Volvé a intentar.`;
  }
  return clean;
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatBytesLocale(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(".", ",")} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1).replace(".", ",")} GB`;
}

export function remoteQuotaAccountLabel(agent: AgentKind, hostName: string): string {
  return `${agent} · ${hostName}`;
}

export function remoteUpdateConfirmText(hostName: string, liveSessions: number): string {
  return `Hay ${liveSessions} sesiones corriendo en ${hostName}. Actualizar las cierra. ¿Seguir?`;
}

export function remoteUnsupportedArchText(arch: string): string {
  return `pas todavía no tiene versión para ${arch}. La Terminal SSH funciona igual.`;
}

export function remoteAgentDisabledReason(hostName: string): string {
  return `No está instalado en ${hostName}.`;
}
