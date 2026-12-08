import { describe, expect, it } from "vitest";
import {
  canConvertOrcaYaml,
  formatSecs,
  stepLabel,
  trustCommandList,
} from "./setup";

describe("setup state helpers", () => {
  it("formats seconds in Spanish short units", () => {
    expect(formatSecs(0.12)).toBe("0,1 s");
    expect(formatSecs(18.4)).toBe("18 s");
    expect(formatSecs(65)).toBe("1 min 05 s");
  });

  it("computes stepLabel for running, finished, and failed setup", () => {
    expect(
      stepLabel({
        steps: [{ label: "npm ci", state: "running" }],
        current: 0,
        log_tail: [],
        finished: false,
        waiting_for_agent: true,
      }),
    ).toBe("Preparando entorno");

    expect(
      stepLabel({
        steps: [{ label: "npm ci", state: "done", secs: 4 }],
        current: 0,
        log_tail: [],
        finished: true,
        waiting_for_agent: false,
      }),
    ).toBe("Listo");

    expect(
      stepLabel({
        steps: [{ label: "npm ci", state: "failed", exit_code: 1 }],
        current: 0,
        log_tail: [],
        failed_message: "falló (código 1)",
        finished: false,
        waiting_for_agent: true,
      }),
    ).toBe("Falló: falló (código 1)");
  });

  it("shows Convert button only when orca.yaml exists without .pas/worktree.toml", () => {
    expect(canConvertOrcaYaml({ has_orca_yaml: true, has_pas_toml: false })).toBe(true);
    expect(canConvertOrcaYaml({ has_orca_yaml: true, has_pas_toml: true })).toBe(false);
    expect(canConvertOrcaYaml({ has_orca_yaml: false, has_pas_toml: false })).toBe(false);
  });

  it("returns commands for trust dialog", () => {
    expect(
      trustCommandList({
        hash: "abc",
        file_name: ".pas/worktree.toml",
        commands: ["Copiar: .env", "npm ci"],
      }),
    ).toEqual(["Copiar: .env", "npm ci"]);
  });
});
