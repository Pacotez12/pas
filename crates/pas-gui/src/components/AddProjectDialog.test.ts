import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DiscoveredProject } from "../api/pas";
import { AddProjectDialog } from "./ProjectDialogs";
import { ProjectCombobox } from "./newSession/ProjectCombobox";

describe("AddProjectDialog (F2)", () => {
  it("muestra Dónde vive, pestañas Carpeta / Clonar / Nuevo y sugerencias con fecha relativa del último commit", () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const initialDiscovered: DiscoveredProject[] = [
      {
        name: "agendturnos-prog4",
        path: "/home/tester/Proyectos/agendturnos-prog4",
        last_commit_at: nowSec - 3 * 3600,
      },
      {
        name: "enex-codbarra",
        path: "/home/tester/Proyectos/enex-codbarra",
        last_commit_at: nowSec - 6 * 86400,
      },
    ];

    const html = renderToStaticMarkup(
      createElement(AddProjectDialog, {
        open: true,
        onClose: vi.fn(),
        onSubmit: vi.fn(),
        initialTab: "folder",
        initialDiscovered,
      }),
    );

    expect(html).toContain("Agregar proyecto");
    expect(html).toContain("Dónde vive");
    expect(html).toContain("Esta computadora");
    expect(html).toContain("Carpeta");
    expect(html).toContain("Clonar");
    expect(html).toContain("Nuevo");
    expect(html).toContain('id="ap-path"');
    expect(html).toContain("Pegá una ruta o elegí una carpeta");
    expect(html).toContain("Elegir…");
    expect(html).toContain("Repos con actividad reciente");
    expect(html).toContain('data-discovered-path="/home/tester/Proyectos/agendturnos-prog4"');
    expect(html).toContain("commit hace 3 h");
    expect(html).toContain("commit hace 6 d");
    expect(html).toContain(
      "No muestra carpetas ocultas, SDKs (flutter), ni carpetas de trabajo de otras apps.",
    );
  });

  it("muestra pestaña Clonar con URL del repo, Se clona en, Cambiar… y Clonar y agregar", () => {
    const html = renderToStaticMarkup(
      createElement(AddProjectDialog, {
        open: true,
        onClose: vi.fn(),
        onSubmit: vi.fn(),
        initialTab: "clone",
        initialHomeDir: "/home/tester",
      }),
    );

    expect(html).toContain("URL del repo");
    expect(html).toContain("Se clona en");
    expect(html).toContain("Cambiar…");
    expect(html).toContain("Clonar y agregar");
  });

  it("muestra pestaña Nuevo con Nombre, Se crea en, Iniciar git, repo privado en GitHub y Crear proyecto", () => {
    const html = renderToStaticMarkup(
      createElement(AddProjectDialog, {
        open: true,
        onClose: vi.fn(),
        onSubmit: vi.fn(),
        initialTab: "new",
        initialHomeDir: "/home/tester",
      }),
    );

    expect(html).toContain("Nombre");
    expect(html).toContain("Se crea en");
    expect(html).toContain("Cambiar…");
    expect(html).toContain("Iniciar git");
    expect(html).toContain("Crear también el repo privado en GitHub (con gh)");
    expect(html).toContain("Crear proyecto");
  });

  it("el submenú Agregar proyecto de ProjectCombobox incluye Buscar carpeta, Clonar desde URL y Proyecto nuevo", () => {
    const html = renderToStaticMarkup(
      createElement(ProjectCombobox, {
        open: true,
        onOpenChange: vi.fn(),
        projects: [],
        recentProjectIds: [],
        selectedProjectId: "",
        initialSubmenuOpen: true,
        onSelectProject: vi.fn(),
        onRequestBrowseFolder: vi.fn(),
      }),
    );

    expect(html).toContain("Buscar carpeta…");
    expect(html).toContain("Clonar desde URL…");
    expect(html).toContain("Proyecto nuevo…");
  });
});
