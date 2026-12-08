import { describe, expect, it } from "vitest";
import type { SessionInfo, SessionState } from "../api/pas";
import { buildMiniRows } from "./mini";

function makeSession(
  id: string,
  state: SessionState,
  opts: { title?: string; state_changed_at?: number } = {},
): SessionInfo {
  return {
    id,
    title: opts.title ?? id,
    cwd: `/tmp/${id}`,
    command: ["claude"],
    state,
    created_at: 1_700_000_000,
    state_changed_at: opts.state_changed_at ?? 1_700_000_100,
    project_id: null,
    account_id: null,
    mode: "terminal",
    last_line: null,
    waiting_summary: null,
  };
}

describe("state/mini", () => {
  it("ordena Te necesita, Trabajando, Terminó sin ver, oculta inactivas y cuenta necesidades", () => {
    const now = 1_700_000_600 * 1000;
    const sNeed = makeSession("need-1", { state: "waiting" }, { title: "SMS Itaú", state_changed_at: 1_700_000_480 });
    const sWork = makeSession("work-1", { state: "running" }, { title: "Vista Todos", state_changed_at: 1_700_000_300 });
    const sDoneUnseen = makeSession("done-unseen", { state: "idle" }, { title: "README", state_changed_at: 1_700_000_500 });
    const sDoneErrUnseen = makeSession("done-err", { state: "exited", code: 1 }, { title: "Migración", state_changed_at: 1_700_000_550 });
    const sDoneSeen = makeSession("done-seen", { state: "idle" }, { title: "Inactiva", state_changed_at: 1_700_000_100 });

    const seenAt = {
      "done-seen": 1_700_000_200 * 1000,
    };

    const result = buildMiniRows(
      [sDoneSeen, sDoneUnseen, sWork, sDoneErrUnseen, sNeed],
      seenAt,
      now,
    );

    expect(result.needsCount).toBe(1);
    expect(result.rows.map((r) => r.sessionId)).toEqual([
      "need-1",
      "work-1",
      "done-err",
      "done-unseen",
    ]);
    expect(result.rows[0]).toMatchObject({
      sessionId: "need-1",
      title: "SMS Itaú",
      stateKind: "waiting",
      isError: false,
    });
    expect(result.rows[2].isError).toBe(true);
  });
});
