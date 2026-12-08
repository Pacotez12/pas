import { describe, expect, it } from "vitest";
import {
  buildOutOfBlockNotice,
  buildPortVarsPreview,
  filterVisiblePorts,
  portPillKind,
  validatePortCfg,
} from "./ports";

describe("state/ports", () => {
  it("strip_hidden_when_nothing_listens", () => {
    expect(filterVisiblePorts([], new Set())).toEqual([]);
    expect(
      filterVisiblePorts(
        [{ port: 8010, pid: 100, comm: "php", cmdline: "php artisan serve", in_block: true }],
        new Set([100]),
      ),
    ).toEqual([]);
  });

  it("out_of_block_pill_is_need_color_and_opens_popover", () => {
    expect(portPillKind({ port: 8010, pid: 1, comm: "php", cmdline: "php", in_block: true })).toBe(
      "ok",
    );
    expect(portPillKind({ port: 8000, pid: 2, comm: "php", cmdline: "php", in_block: false })).toBe(
      "need",
    );
  });

  it("notify_agent_fills_composer_without_sending", () => {
    const text = buildOutOfBlockNotice(8000, [8010, 8019]);
    expect(text).toBe(
      "El puerto 8000 está fuera de tu bloque (8010–8019). Usá $PAS_PORT.",
    );
  });

  it("settings_validation_messages", () => {
    expect(validatePortCfg(80, 10)).toContain("1024");
    expect(validatePortCfg(8000, 51)).toContain("50");
    expect(validatePortCfg(8000, 10)).toBeNull();

    expect(buildPortVarsPreview(8000, 10, 1)).toEqual({
      first: "8010",
      second: "8011",
      last: "8019",
      lastName: "PAS_PORT_10",
      range: "8010-8019",
    });
  });
});
