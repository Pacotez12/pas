// Aceptación P9 etapa A · interfaz SSH (spec docs/superpowers/specs/2026-12-05-pas-p9-ssh.md §1-§2, plan tarea 5).
// Escrita por el orquestador; no se cambia para que pase.
// Contrato de src/state/ssh.ts (los tipos siguen a pas-core SshHostState / SshPromptKind):
//   type SshHostState = { state: "disconnected" } | { state: "connecting" } | { state: "connected" }
//     | { state: "reconnecting"; attempt: number; retry_in_secs: number } | { state: "auth_failed" | "reconnect_failed" | "error"; message: string }
//   sshStateLabel(s): "sin conectar" | "conectando" | "conectado" | "reconectando" | "falló la autenticación" | "no se pudo reconectar" | "error"
//   sshStateIcon(s): ícono de estado del rediseño (sin puntitos ni píldoras, mismo StateIcon que las sesiones):
//     connecting/reconnecting -> "running"; connected -> "done"; auth_failed/reconnect_failed -> "waiting" (necesita algo de vos);
//     error -> "failed"; disconnected -> null (sin ícono, texto tenue)
//   sshRetryText(s): "Reintento N en S s" solo en reconnecting; null en el resto
//   sshPromptModel(kind: "Password" | "Passphrase" | "Otp" | "HostKeyNew" | "HostKeyChanged"):
//     { input: "secret" | "code" | null; primary: string; secondary: string; focus: "input" | "primary" | "secondary"; danger: boolean }
//     Password/Passphrase -> input "secret", primary "Conectar", secondary "Cancelar", focus "input"
//     Otp -> input "code", primary "Conectar", secondary "Cancelar", focus "input"
//     HostKeyNew -> input null, primary "Conectar y recordar", secondary "Cancelar", focus "primary", danger false
//     HostKeyChanged -> input null, primary "No conectar", secondary "Confío, reemplazar la clave", focus "primary", danger true
//   Además (revisión de código, no vitest): SshPromptDialog limpia el valor escrito al responder o cancelar y no lo guarda en
//   ningún estado global, store, localStorage ni log.
import { describe, expect, it } from "vitest";
import { sshPromptModel, sshRetryText, sshStateIcon, sshStateLabel } from "./ssh";

describe("estados de host SSH", () => {
  it("etiquetas", () => {
    expect(sshStateLabel({ state: "disconnected" })).toBe("sin conectar");
    expect(sshStateLabel({ state: "connecting" })).toBe("conectando");
    expect(sshStateLabel({ state: "connected" })).toBe("conectado");
    expect(sshStateLabel({ state: "reconnecting", attempt: 2, retry_in_secs: 2 })).toBe("reconectando");
    expect(sshStateLabel({ state: "auth_failed", message: "x" })).toBe("falló la autenticación");
    expect(sshStateLabel({ state: "reconnect_failed", message: "x" })).toBe("no se pudo reconectar");
    expect(sshStateLabel({ state: "error", message: "x" })).toBe("error");
  });

  it("íconos", () => {
    expect(sshStateIcon({ state: "disconnected" })).toBeNull();
    expect(sshStateIcon({ state: "connecting" })).toBe("running");
    expect(sshStateIcon({ state: "reconnecting", attempt: 1, retry_in_secs: 1 })).toBe("running");
    expect(sshStateIcon({ state: "connected" })).toBe("done");
    expect(sshStateIcon({ state: "auth_failed", message: "x" })).toBe("waiting");
    expect(sshStateIcon({ state: "reconnect_failed", message: "x" })).toBe("waiting");
    expect(sshStateIcon({ state: "error", message: "x" })).toBe("failed");
  });

  it("texto de reintento", () => {
    expect(sshRetryText({ state: "reconnecting", attempt: 3, retry_in_secs: 4 })).toBe("Reintento 3 en 4 s");
    expect(sshRetryText({ state: "reconnecting", attempt: 7, retry_in_secs: 30 })).toBe("Reintento 7 en 30 s");
    expect(sshRetryText({ state: "connected" })).toBeNull();
  });
});

describe("cuadro de pedido de ssh", () => {
  it("contraseña, passphrase y código", () => {
    for (const k of ["Password", "Passphrase"] as const)
      expect(sshPromptModel(k)).toEqual({ input: "secret", primary: "Conectar", secondary: "Cancelar", focus: "input", danger: false });
    expect(sshPromptModel("Otp")).toEqual({ input: "code", primary: "Conectar", secondary: "Cancelar", focus: "input", danger: false });
  });

  it("clave nueva y clave cambiada", () => {
    expect(sshPromptModel("HostKeyNew")).toEqual({ input: null, primary: "Conectar y recordar", secondary: "Cancelar", focus: "primary", danger: false });
    expect(sshPromptModel("HostKeyChanged")).toEqual({ input: null, primary: "No conectar", secondary: "Confío, reemplazar la clave", focus: "primary", danger: true });
  });
});
