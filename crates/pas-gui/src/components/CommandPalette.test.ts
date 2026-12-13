import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ArrowsClockwise, Gear, HardDrives, MagnifyingGlass, UserCircle } from "@phosphor-icons/react";
import { describe, expect, it, vi } from "vitest";
import { CommandPalette } from "./CommandPalette";

function extractActionButton(html: string, id: string): string {
  const escaped = `action:${id}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(new RegExp(`<button[^>]*data-palette-id="${escaped}"[^>]*>[\\s\\S]*?<\\/button>`));
  return match?.[0] ?? "";
}

function iconPaths(icon: ReturnType<typeof createElement>): string {
  const html = renderToStaticMarkup(icon);
  return Array.from(html.matchAll(/<path[^>]*d="([^"]+)"/g))
    .map((m) => m[1])
    .join("|");
}

describe("CommandPalette íconos de acciones", () => {
  it("usa HardDrives y ArrowsClockwise para SSH, y distingue Cuentas (UserCircle) de Ajustes (Gear)", () => {
    const html = renderToStaticMarkup(
      createElement(CommandPalette, {
        open: true,
        layout: { tabs: [], activeTabId: null },
        sessions: [],
        projects: [],
        projectsById: new Map(),
        accountsById: new Map(),
        hasActiveSession: false,
        onClose: vi.fn(),
        onSelectSession: vi.fn(),
        onNewSessionForProject: vi.fn(),
        onOpenPathInEditor: vi.fn(),
        onRunAction: vi.fn(),
      }),
    );

    const searchPaths = iconPaths(createElement(MagnifyingGlass, { size: 16 }));
    const hardDrivesPaths = iconPaths(createElement(HardDrives, { size: 16 }));
    const refreshPaths = iconPaths(createElement(ArrowsClockwise, { size: 16 }));
    const userCirclePaths = iconPaths(createElement(UserCircle, { size: 16 }));
    const gearPaths = iconPaths(createElement(Gear, { size: 16 }));

    const addSshBtn = extractActionButton(html, "add-ssh-host");
    const refreshSshBtn = extractActionButton(html, "refresh-ssh-hosts");
    const accountsBtn = extractActionButton(html, "accounts");
    const settingsBtn = extractActionButton(html, "settings");

    expect(addSshBtn).not.toContain(searchPaths);
    expect(addSshBtn).toContain(hardDrivesPaths);

    expect(refreshSshBtn).not.toContain(searchPaths);
    expect(refreshSshBtn).toContain(refreshPaths);

    expect(accountsBtn).toContain(userCirclePaths);
    expect(settingsBtn).toContain(gearPaths);
    expect(accountsBtn).not.toContain(gearPaths);
  });
});
