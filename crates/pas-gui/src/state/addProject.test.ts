import { describe, expect, it } from "vitest";
import {
  ADD_PROJECT_SUBMENU_ITEMS,
  buildProjectDestination,
  deriveRepoFolderName,
  expandHomePath,
  formatCommitRelativeAge,
  normalizeCloneUrl,
  pickSuggestedParentDir,
  sanitizeProjectFolderName,
} from "./addProject";

describe("addProject: derivar carpeta y normalizar URL de clone", () => {
  it("deriva el nombre de la carpeta desde URLs HTTPS, SSH, sin esquema o ruta local", () => {
    expect(deriveRepoFolderName("https://github.com/usuario-demo/mi-app.git")).toBe("mi-app");
    expect(deriveRepoFolderName("https://github.com/usuario-demo/mi-app/")).toBe("mi-app");
    expect(deriveRepoFolderName("github.com/usuario-demo/pas")).toBe("pas");
    expect(deriveRepoFolderName("git@github.com:org-demo/servicio-api.git")).toBe("servicio-api");
    expect(deriveRepoFolderName("ssh://git@git.ejemplo.local/equipo/herramienta.git")).toBe(
      "herramienta",
    );
    expect(deriveRepoFolderName("/tmp/repos/prueba.git")).toBe("prueba");
    expect(deriveRepoFolderName("   ")).toBe("");
    expect(deriveRepoFolderName("https://github.com/")).toBe("");
  });

  it("normaliza URLs sin esquema agregando https:// sin tocar SSH ni rutas locales", () => {
    expect(normalizeCloneUrl("  github.com/usuario-demo/pas  ")).toBe(
      "https://github.com/usuario-demo/pas",
    );
    expect(normalizeCloneUrl("https://github.com/usuario-demo/pas.git")).toBe(
      "https://github.com/usuario-demo/pas.git",
    );
    expect(normalizeCloneUrl("git@github.com:usuario-demo/pas.git")).toBe(
      "git@github.com:usuario-demo/pas.git",
    );
    expect(normalizeCloneUrl("ssh://git@ejemplo.local/repo.git")).toBe(
      "ssh://git@ejemplo.local/repo.git",
    );
    expect(normalizeCloneUrl("/tmp/repo-local")).toBe("/tmp/repo-local");
    expect(normalizeCloneUrl("~/repos/mi-repo")).toBe("~/repos/mi-repo");
    expect(normalizeCloneUrl("   ")).toBe("");
  });

  it("sanitiza nombres de proyecto nuevo y arma la ruta de destino", () => {
    expect(sanitizeProjectFolderName("  gastos familia  ")).toBe("gastos-familia");
    expect(sanitizeProjectFolderName("../escape")).toBe("escape");
    expect(sanitizeProjectFolderName("a/b\\c")).toBe("a-b-c");
    expect(sanitizeProjectFolderName("...")).toBe("");

    expect(buildProjectDestination("/home/tester/Proyectos", "pas")).toBe(
      "/home/tester/Proyectos/pas",
    );
    expect(buildProjectDestination("/home/tester/Proyectos/", "gastos-familia")).toBe(
      "/home/tester/Proyectos/gastos-familia",
    );
    expect(buildProjectDestination("/home/tester/Proyectos", "")).toBe("");
  });
});

describe("addProject: carpeta padre sugerida, tilde y fecha relativa del último commit", () => {
  it("elige discover_dirs[0] si existe, o ~/Proyectos con homeDir", () => {
    expect(pickSuggestedParentDir(["~/Codigo", "~/Trabajo"], "/home/tester")).toBe(
      "/home/tester/Codigo",
    );
    expect(pickSuggestedParentDir([], "/home/tester")).toBe("/home/tester/Proyectos");
    expect(pickSuggestedParentDir(null, "/home/tester/")).toBe("/home/tester/Proyectos");
    expect(pickSuggestedParentDir(null, null)).toBe("~/Proyectos");
  });

  it("expande ~ con el homeDir del equipo o servidor correspondiente", () => {
    expect(expandHomePath("~/Proyectos/pas", "/home/tester")).toBe("/home/tester/Proyectos/pas");
    expect(expandHomePath("~", "/home/tester")).toBe("/home/tester");
    expect(expandHomePath("/srv/codigo/pas", "/home/tester")).toBe("/srv/codigo/pas");
    expect(expandHomePath("~/Proyectos/pas", null)).toBe("~/Proyectos/pas");
  });

  it("formatea la fecha relativa del último commit en español", () => {
    const nowSec = 1_700_000_000;
    expect(formatCommitRelativeAge(null, nowSec)).toBe("");
    expect(formatCommitRelativeAge(undefined, nowSec)).toBe("");
    expect(formatCommitRelativeAge(nowSec - 1200, nowSec)).toBe("commit hace menos de 1 h");
    expect(formatCommitRelativeAge(nowSec - 3 * 3600, nowSec)).toBe("commit hace 3 h");
    expect(formatCommitRelativeAge(nowSec - 24 * 3600, nowSec)).toBe("commit hace 1 d");
    expect(formatCommitRelativeAge(nowSec - 6 * 86400, nowSec)).toBe("commit hace 6 d");
  });

  it("expone las 3 acciones del submenú Agregar proyecto (Carpeta, Clonar, Nuevo)", () => {
    expect(ADD_PROJECT_SUBMENU_ITEMS.map((i) => i.tab)).toEqual(["folder", "clone", "new"]);
  });
});
