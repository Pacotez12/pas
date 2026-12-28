import { desplegarTurno } from "./_chat-linear-comun";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  E2EContext,
  FAKE_AGENT_BIN,
  PAS_CLI_BIN,
  addProjectViaUi,
  openFakeAgentSessionViaUi,
  readTextContent,
  typeLineInPane,
  waitForPaneText,
  answerTrustIfAsked,
  getSidebarMode,
  setSidebarMode,
  setQuotaStyle,
} from "./helpers";

// Botón visible por su texto exacto (diseño Linear 2026-12-08: el hilo ya no tiene clases de la tarjeta "Turno N").
async function clickButtonByText(b: WebdriverIO.Browser, text: string): Promise<void> {
  await b.waitUntil(async () => {
    for (const el of await b.$$("button")) {
      if (!(await el.isDisplayed())) continue;
      if (((await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), el)) as string) === text) { await el.click(); return true; }
    }
    return false;
  }, { timeout: 10_000, timeoutMsg: `no apareció el botón "${text}"` });
}

describe("pas-gui e2e", () => {
  it("muestra Programar… en el menú de sesión terminal", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-programado");
      await ctx.startPasd();
      const browser = await ctx.openApp();
      await addProjectViaUi(browser, repoPath);
      await openFakeAgentSessionViaUi(browser);
      await waitForPaneText(browser, 0, "fake-agent listo");
      await browser.$(".pas-terminal-pane .pas-chat-head").click({ button: "right" });
      await browser.$(".pas-chat-head-menu").waitForDisplayed({ timeout: 5_000 });
      expect(await readTextContent(browser, ".pas-chat-head-menu")).toContain("Programar…");
    } finally {
      await ctx.cleanup();
    }
  });

  it("agrega un proyecto, abre fake-agent, escribe echo hola y lo muestra", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-hola");
      await ctx.startPasd();
      const browser = await ctx.openApp();

      await addProjectViaUi(browser, repoPath);
      await setSidebarMode(browser, "project");

      await browser.waitUntil(
        async () => (await readTextContent(browser, ".pas-sidebar")).includes("proyecto-hola"),
        { timeout: 10_000, timeoutMsg: "El proyecto no apareció en la sidebar." },
      );

      await openFakeAgentSessionViaUi(browser);
      await waitForPaneText(browser, 0, "fake-agent listo");

      await typeLineInPane(browser, 0, "echo hola");
      const content = await waitForPaneText(browser, 0, "\nhola");
      expect(content).toContain("hola");
    } finally {
      await ctx.cleanup();
    }
  });

  it("hace split a la derecha con dos terminales vivas", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-split");
      await ctx.startPasd();
      const browser = await ctx.openApp();

      await addProjectViaUi(browser, repoPath);
      await openFakeAgentSessionViaUi(browser);
      await waitForPaneText(browser, 0, "fake-agent listo");

      await openFakeAgentSessionViaUi(browser, { splitRightFromPane: 0 });

      await browser.waitUntil(
        async () => (await browser.$$(".pas-split.is-row .pas-pane")).length === 2,
        { timeout: 10_000, timeoutMsg: "No se crearon dos paneles en split horizontal." },
      );

      await waitForPaneText(browser, 1, "fake-agent listo");

      await typeLineInPane(browser, 0, "echo terminal-uno");
      await waitForPaneText(browser, 0, "\nterminal-uno");

      await typeLineInPane(browser, 1, "echo terminal-dos");
      await waitForPaneText(browser, 1, "\nterminal-dos");
    } finally {
      await ctx.cleanup();
    }
  });

  it("conserva el layout y el contenido al cerrar y reabrir la app", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-persiste");
      await ctx.startPasd();
      const browser1 = await ctx.openApp();

      await addProjectViaUi(browser1, repoPath);
      await openFakeAgentSessionViaUi(browser1);
      await waitForPaneText(browser1, 0, "fake-agent listo");
      await typeLineInPane(browser1, 0, "echo marca-izquierda");
      await waitForPaneText(browser1, 0, "\nmarca-izquierda");

      await openFakeAgentSessionViaUi(browser1, { splitRightFromPane: 0 });
      await browser1.waitUntil(
        async () => (await browser1.$$(".pas-split.is-row .pas-pane")).length === 2,
        { timeout: 10_000 },
      );
      await waitForPaneText(browser1, 1, "fake-agent listo");
      await typeLineInPane(browser1, 1, "echo marca-derecha");
      await waitForPaneText(browser1, 1, "\nmarca-derecha");

      // Esperar que el debounce de 150 ms persista el split en gui-layout.json.
      await browser1.waitUntil(
        async () => {
          if (!fs.existsSync(ctx.layoutFile)) return false;
          const raw = fs.readFileSync(ctx.layoutFile, "utf8");
          return raw.includes('"kind":"split"');
        },
        { timeout: 5_000, timeoutMsg: "No se persistió el layout con split en gui-layout.json." },
      );

      // Cerrar solo la ventana/app; pasd sigue corriendo.
      await ctx.closeApp();

      const browser2 = await ctx.openApp();

      await browser2.waitUntil(
        async () => (await browser2.$$(".pas-split.is-row .pas-pane")).length === 2,
        {
          timeout: 10_000,
          timeoutMsg: "Al reabrir la app no se restauró el split de dos paneles.",
        },
      );

      await waitForPaneText(browser2, 0, "marca-izquierda");
      await waitForPaneText(browser2, 1, "marca-derecha");

      // Confirmar que las terminales siguen vivas tras reabrir.
      await typeLineInPane(browser2, 1, "echo sigue-vivo");
      await waitForPaneText(browser2, 1, "\nsigue-vivo");
    } finally {
      await ctx.cleanup();
    }
  });

  it("muestra desconectado al matar pasd y se reconecta al volver", async () => {
    const ctx = new E2EContext({
      pasdBinOverride: "/ruta/inexistente/pasd-deshabilitado-para-e2e",
    });
    try {
      const repoPath = ctx.createGitRepo("proyecto-reconecta");
      await ctx.startPasd();
      const browser = await ctx.openApp();

      await addProjectViaUi(browser, repoPath);
      await openFakeAgentSessionViaUi(browser);
      await waitForPaneText(browser, 0, "fake-agent listo");

      await browser.waitUntil(
        async () => {
          const sidebar = await readTextContent(browser, ".pas-sidebar");
          return sidebar.includes("Sesiones · 1");
        },
        { timeout: 10_000 },
      );

      // Matar pasd por su PID guardado; con PAS_PASD_BIN inexistente no puede autoarrancar.
      await ctx.killPasd();

      await browser.waitUntil(
        async () => browser.$(".pas-banner").isExisting(),
        {
          timeout: 10_000,
          timeoutMsg: "No apareció el aviso de desconexión tras matar pasd.",
        },
      );

      const bannerText = await browser.$(".pas-banner").getText();
      expect(bannerText).toContain("Se perdió la conexión con pasd");

      // Volver a levantar pasd en el mismo socket y data-dir: la app reconecta sola y actualiza la sidebar.
      await ctx.startPasd();

      await browser.waitUntil(
        async () => {
          const bannerExists = await browser.$(".pas-banner").isExisting();
          const sidebar = await readTextContent(browser, ".pas-sidebar");
          // Desde 2026-12-08 la sesión vuelve como interrumpida y el contador cuenta todas las filas visibles.
          return !bannerExists && sidebar.includes("Interrumpidas") && sidebar.includes("Sesiones · 1");
        },
        {
          timeout: 15_000,
          timeoutMsg: "La app no reconectó ni actualizó el estado al volver pasd.",
        },
      );

      await setSidebarMode(browser, "project");
      const sidebarText = await readTextContent(browser, ".pas-sidebar");
      expect(sidebarText).toContain("proyecto-reconecta");
    } finally {
      await ctx.cleanup();
    }
  });

  it("muestra la franja al terminar una sesión y permite reabrirla en el mismo pane", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-reabrir");
      await ctx.startPasd();
      const browser = await ctx.openApp();

      await addProjectViaUi(browser, repoPath);
      await openFakeAgentSessionViaUi(browser);
      await waitForPaneText(browser, 0, "fake-agent listo");

      await typeLineInPane(browser, 0, "echo antes-de-salir");
      await waitForPaneText(browser, 0, "\nantes-de-salir");

      const oldSessionId = await browser.$(".pas-pane").getAttribute("data-session-id");
      expect(oldSessionId).toBeTruthy();

      await typeLineInPane(browser, 0, "exit 0");

      try {
        await browser.waitUntil(
          async () => {
            const text = await readTextContent(browser, ".pas-pane-exited-bar");
            return text.includes("La sesión terminó (código 0).");
          },
          { timeout: 10_000, interval: 100 },
        );
      } catch {
        const barText = await readTextContent(browser, ".pas-pane-exited-bar");
        const sidebarText = await readTextContent(browser, ".pas-sidebar");
        const buf = await browser.execute(() => {
          const host = document.querySelector(".pas-pane .pas-terminal-host") as
            | (HTMLDivElement & { __pasReadBuffer?: () => string })
            | null;
          return host?.__pasReadBuffer?.() ?? "";
        });
        throw new Error(
          `No apareció la franja de sesión terminada con código 0. bar=${JSON.stringify(barText)} sidebar=${JSON.stringify(sidebarText)} buf=${JSON.stringify(buf.trim())}`,
        );
      }

      // El pane conserva lo último que mostró antes de salir.
      await waitForPaneText(browser, 0, "antes-de-salir");

      await browser.$(".pas-pane-exited-bar button.is-primary").click();

      await browser.waitUntil(
        async () => {
          const barExists = await browser.$(".pas-pane-exited-bar").isExisting();
          const currentId = await browser.$(".pas-pane").getAttribute("data-session-id");
          return !barExists && Boolean(currentId) && currentId !== oldSessionId;
        },
        {
          timeout: 10_000,
          timeoutMsg: "Reabrir no reemplazó la sesión terminada en el mismo pane.",
        },
      );

      await waitForPaneText(browser, 0, "fake-agent listo");
      await typeLineInPane(browser, 0, "echo despues-de-reabrir");
      await waitForPaneText(browser, 0, "\ndespues-de-reabrir");

      const sidebar = await readTextContent(browser, ".pas-sidebar");
      expect(sidebar).toContain("Sesiones · 1");
    } finally {
      await ctx.cleanup();
    }
  });

  it("crea una cuenta en tempdir, abre sesión con esa cuenta y muestra punto naranja al simular hook", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-cuenta");
      const accountDir = path.join(ctx.tmpDir, "fake-claude-account");
      fs.mkdirSync(accountDir, { recursive: true });
      ctx.createFakeAgentAlias("claude");

      await ctx.startPasd();
      const browser = await ctx.openApp();

      await addProjectViaUi(browser, repoPath);

      // Abrir pantalla Cuentas desde la barra lateral (desde 2026-12-07 el engranaje abre Ajustes).
      for (const item of await browser.$$(".pas-nav-item")) {
        if ((await item.getText()).includes("Cuentas")) { await item.click(); break; }
      }
      await browser.$(".pas-accounts-view").waitForDisplayed({ timeout: 10_000 });

      // Agregar cuenta apuntando al tempdir.
      await browser.$('[data-testid="accounts-add"]').click();
      const nameInput = await browser.$("#acc-name");
      await nameInput.waitForDisplayed({ timeout: 10_000 });
      await nameInput.setValue("Personal");

      const dirRadios = await browser.$$('.pas-dialog-card button[role="radio"]');
      for (const radio of dirRadios) {
        if ((await radio.getText()).includes("Usar uno existente")) {
          await radio.click();
          break;
        }
      }
      const dirInput = await browser.$("#acc-dir");
      await dirInput.waitForDisplayed({ timeout: 10_000 });
      await dirInput.setValue(accountDir);

      await browser.$('.pas-dialog-card button[type="submit"]').click();

      await answerTrustIfAsked(browser);
      await browser.waitUntil(
        async () =>
          browser.execute(() => document.querySelector(".pas-dialog-backdrop") === null),
        { timeout: 10_000, interval: 50 },
      );

      await setQuotaStyle(browser, "justa");
      await browser.$('[data-testid="sidebar-accounts-nav"]').click();
      await browser.$(".pas-accounts-view").waitForDisplayed({ timeout: 5_000 });

      // Verificar cuenta en la pantalla Cuentas y anillo de cuota (desde 2026-12-07 en la barra de estado, mockup anillos-lugar A).
      await browser.waitUntil(
        async () =>
          (await readTextContent(browser, ".pas-accounts-view")).includes("Personal") &&
          // 2026-12-08 rumbo Linear §4: logo + porcentaje al pie de la barra lateral.
          (await browser.$('.pas-sidebar [data-testid="quota-item"]').isDisplayed()) &&
          (await readTextContent(browser, '.pas-sidebar [data-testid="quota-list"]')).includes("—"),
        { timeout: 10_000, timeoutMsg: "La cuenta o su anillo de cuota no aparecieron." },
      );

      // Verificar aviso único arriba y diálogo de confirmación de hooks desde el menú de tres puntos.
      await browser.$(".pas-acc-warn").waitForDisplayed({ timeout: 10_000 });
      expect(await readTextContent(browser, ".pas-acc-warn")).toContain(
        "no tienen los hooks de pas",
      );
      await browser.$$(".pas-acc-card .pas-acc-lk")[0].click();
      await browser.$(".pas-acc-overflow-menu button:first-child").click();
      await browser.$(".pas-hooks-path").waitForDisplayed({ timeout: 10_000 });
      const hooksPathText = await readTextContent(browser, ".pas-hooks-path");
      expect(hooksPathText).toBe(path.join(accountDir, "settings.json"));
      await browser.$(".pas-dialog-actions button:first-child").click();
      await browser.waitUntil(
        async () =>
          browser.execute(() => document.querySelector(".pas-dialog-backdrop") === null),
        { timeout: 10_000, interval: 50 },
      );

      // Con el aviso general visible, la tarjeta de agy no repite la advertencia: dice "Sin hooks" en gris (2026-12-13).
      const agyCardText = await readTextContent(
        browser,
        '[data-agent-group="agy"] .pas-acc-card',
      );
      expect(agyCardText).toContain("Sin hooks");
      expect(agyCardText).not.toContain("faltan los hooks");

      // Volver al workspace y cambiar a vista Proyecto para verificar el árbol.
      await browser.$('[data-testid="sidebar-accounts-nav"]').click();
      await setSidebarMode(browser, "project");

      // Abrir sesión de Claude Code con la cuenta Personal.
      await browser.$(".pas-new-btn").click();
      await browser.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      const accountComboText = await readTextContent(
        browser,
        '.pas-dialog-card button[role="combobox"][aria-label="Cuenta"]',
      );
      expect(accountComboText).toContain("Personal");

      await browser.$('.pas-dialog-card button[type="submit"]').click();

      await answerTrustIfAsked(browser);
      await browser.waitUntil(
        async () =>
          browser.execute(() => document.querySelector(".pas-dialog-backdrop") === null),
        { timeout: 10_000, interval: 50 },
      );

      await waitForPaneText(browser, 0, "fake-agent listo");

      const sessionId = await browser.$(".pas-pane").getAttribute("data-session-id");
      expect(sessionId).toBeTruthy();

      // Simular hook PermissionRequest con pas hook y PAS_SESSION_ID.
      execFileSync(PAS_CLI_BIN, ["hook", "claude", "PermissionRequest"], {
        env: {
          ...process.env,
          PAS_SESSION_ID: sessionId,
          PAS_SOCKET: ctx.socketPath,
        },
        input: "{}",
        stdio: ["pipe", "pipe", "pipe"],
      });

      // Confirmar punto rosa en sidebar + texto "Personal · esperando tu respuesta".
      await browser.waitUntil(
        async () => {
          const sidebarHasWaitDot = await browser
            .$(`.pas-sidebar .pas-ses[data-session-id="${sessionId}"] [data-testid='state-icon'][data-state='waiting']`)
            .isExisting();
          // 2026-12-08 rumbo Linear §2: la fila no tiene subtítulo; cuenta y actividad quedan en el title del nombre.
          const metaText = String(await browser.execute(
            (id: string) => document.querySelector(`.pas-sidebar .pas-ses[data-session-id="${id}"] .pas-srow-title`)?.getAttribute("title") ?? "",
            sessionId,
          ));
          return (
            sidebarHasWaitDot &&
            metaText.includes("Personal · esperando tu respuesta")
          );
        },
        {
          timeout: 10_000,
          interval: 100,
          timeoutMsg:
            "No apareció el ícono de esperando ni 'Personal · esperando tu respuesta' en el title de la fila.",
        },
      );

      // Simular UserPromptSubmit y confirmar vuelta a trabajando.
      execFileSync(PAS_CLI_BIN, ["hook", "claude", "UserPromptSubmit"], {
        env: {
          ...process.env,
          PAS_SESSION_ID: sessionId,
          PAS_SOCKET: ctx.socketPath,
        },
        input: "{}",
        stdio: ["pipe", "pipe", "pipe"],
      });

      await browser.waitUntil(
        async () =>
          browser
            .$(`.pas-sidebar .pas-ses[data-session-id="${sessionId}"] [data-testid='state-icon'][data-state='running']`)
            .isExisting(),
        { timeout: 10_000, interval: 100 },
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it("abre un chat con fake-acp-agent, aprueba permiso, muestra diff y visual, y conserva todo al reabrir", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-chat");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [
        {
          type: "plan",
          entries: [
            { content: "Leer exportador", status: "completed" },
            { content: "Agregar CSV", status: "in_progress" },
            { content: "Probar vista", status: "pending" },
          ],
        },
        { type: "text", chunks: ["Busco ", "el archivo."] },
        { type: "tool", title: "Leyó src/export.ts", status: "completed" },
        {
          type: "permission",
          title: "Claude quiere ejecutar un comando",
          detail: "npm test",
          after_allow: "Permiso aprobado, aplico el cambio.",
        },
        {
          type: "diff",
          path: "src/export.ts",
          old_text: "export const v = 1;",
          new_text: "export const v = 2;\nexport const csv = true;",
        },
        {
          type: "visual",
          file: "mockup-exportar.html",
          html: "<html><body><h1>Vista previa CSV</h1></body></html>",
          message: "Te dejo el visual:",
        },
      ]);

      await ctx.startPasd();
      const browser1 = await ctx.openApp();

      await addProjectViaUi(browser1, repoPath);

      // Abrir nueva sesión en modo Chat.
      await browser1.$(".pas-new-btn").click();
      await browser1.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });

      const modeRadios = await browser1.$$(
        '.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]',
      );
      let clickedChat = false;
      for (const radio of modeRadios) {
        const label = String(await browser1.execute((e: HTMLElement) => (e.textContent ?? "").trim(), radio));
        if (label === "Chat") {
          await radio.click();
          clickedChat = true;
          break;
        }
      }
      expect(clickedChat).toBe(true);

      const submitBtn = await browser1.$('.pas-dialog-card button[type="submit"]');
      expect((await readTextContent(browser1, '.pas-dialog-card button[type="submit"] span')).trim()).toBe("Crear");
      await submitBtn.click();
      await answerTrustIfAsked(browser1);

      await browser1.waitUntil(
        async () =>
          browser1.execute(() => document.querySelector(".pas-dialog-backdrop") === null),
        { timeout: 10_000, interval: 50 },
      );

      // Confirmar que se abrió un ChatPane y enviar mensaje con Enter desde el composer.
      await browser1.$(".pas-chat-pane").waitForDisplayed({ timeout: 10_000 });
      const composer = await browser1.$(".pas-chat-ta");
      await composer.click();
      await composer.setValue("Agregá exportación CSV");
      await browser1.$(".pas-chat-send").waitForEnabled({ timeout: 10_000 });
      await browser1.keys(["\uE007"]);

      // Esperar respuesta en streaming, herramienta y tarjeta de permiso (con estado waiting).
      await browser1.waitUntil(
        async () => {
          const feedText = await readTextContent(browser1, ".pas-chat-feed");
          const permExists = await browser1.$(".pas-chat-perm").isExisting();
          const waitDot = await browser1.$(".pas-sidebar [data-testid='state-icon'][data-state='waiting']").isExisting();
          return (
            feedText.includes("Agregá exportación CSV") &&
            feedText.includes("Busco el archivo.") &&
            /Leyó (1 archivo|src\/export\.ts)/.test(feedText) &&
            permExists &&
            waitDot
          );
        },
        {
          timeout: 15_000,
          interval: 100,
          timeoutMsg: "No llegaron los mensajes iniciales o la tarjeta de permiso en el chat.",
        },
      );

      // Aprobar permiso con el botón Permitir.
      await clickButtonByText(browser1, "Permitir una vez");

      // Al terminar, el proceso queda plegado; se despliega para revisar el detalle.
      await desplegarTurno(browser1);

      // Esperar permiso resuelto, resumen de archivos en la tarjeta de tarea y visual en iframe aislado.
      await browser1.waitUntil(
        async () => {
          const permResolved =
            !(await browser1.$(".pas-chat-perm").isExisting());
          const feedText = await readTextContent(browser1, ".pas-chat-feed");
          const filesText = feedText;
          const frameExists = await browser1.$(".pas-chat-vis-frame").isExisting();
          return (
            permResolved &&
            feedText.includes("Permiso aprobado, aplico el cambio.") &&
            feedText.includes("Tareas") &&
            feedText.includes("1 de 3") &&
            filesText.includes("1 archivo") &&
            filesText.includes("+2") &&
            filesText.includes("−1") &&
            frameExists
          );
        },
        {
          timeout: 15_000,
          interval: 100,
          timeoutMsg: "No aparecieron el permiso resuelto, la tarjeta de tarea o el visual tras aprobar.",
        },
      );

      // Desplegar el diff desde "Ver cambios" (fin del turno).
      await clickButtonByText(browser1, "Ver cambios");
      await browser1.$(".pas-chat-diff").waitForDisplayed({ timeout: 5_000 });
      expect(await readTextContent(browser1, ".pas-chat-diff")).toContain("src/export.ts");

      const sandboxAttr = await browser1.$(".pas-chat-vis-frame").getAttribute("sandbox");
      expect(sandboxAttr).toBe("allow-scripts");
      const visHeadText = await readTextContent(browser1, ".pas-chat-vis-head");
      expect(visHeadText).toContain("mockup-exportar.html");
      expect(visHeadText).toContain("Abrir en el navegador");

      const toolTitles = await browser1.execute(() =>
        Array.from(document.querySelectorAll(".pas-chat-tool-title")).map((el) =>
          (el.textContent ?? "").trim(),
        ),
      );
      expect(toolTitles).not.toContain("tc-2");
      expect(toolTitles).toContain("Claude quiere ejecutar un comando");
      // Diseño Linear: la edición es una fila de archivo (ruta + +/−), sin el verbo "Editó".
      expect(await readTextContent(browser1, ".pas-chat-feed")).toContain("src/export.ts");

      // Verificar menú contextual en la cabecera con "Abrir en terminal".
      await browser1.$(".pas-chat-pane .pas-chat-head").click({ button: "right" });
      await browser1.$(".pas-chat-head-menu").waitForDisplayed({ timeout: 5_000 });
      expect(await readTextContent(browser1, ".pas-chat-head-menu")).toContain(
        "Abrir en terminal",
      );

      // Esperar que el layout se guarde en gui-layout.json.
      await browser1.waitUntil(
        async () => fs.existsSync(ctx.layoutFile) && fs.readFileSync(ctx.layoutFile, "utf8").includes('"tabs"'),
        { timeout: 5_000 },
      );

      // Cerrar y reabrir la app (pasd sigue vivo) y verificar que todo reaparece sin duplicados.
      await ctx.closeApp();
      const browser2 = await ctx.openApp();

      await browser2.$(".pas-chat-pane").waitForDisplayed({ timeout: 10_000 });
      await desplegarTurno(browser2);
      await browser2.waitUntil(
        async () => {
          const feedText = await readTextContent(browser2, ".pas-chat-feed");
          const permResolved =
            !(await browser2.$(".pas-chat-perm").isExisting());
          const taskFilesCount = (await browser2.execute(() => Array.from(document.querySelectorAll(".pas-chat-feed button")).filter((e) => (e.textContent ?? "").trim() === "Ver cambios").length)) as number;
          const visCount = (await browser2.$$(".pas-chat-vis-frame")).length;
          const userCount = (await browser2.$$(".pas-chat-me")).length;
          return (
            feedText.includes("Agregá exportación CSV") &&
            feedText.includes("Tareas") &&
            feedText.includes("1 de 3") &&
            feedText.includes("Busco el archivo.") &&
            feedText.includes("Permiso aprobado, aplico el cambio.") &&
            permResolved &&
            taskFilesCount === 1 &&
            visCount === 1 &&
            userCount === 1
          );
        },
        {
          timeout: 15_000,
          interval: 100,
          timeoutMsg: "Al reabrir la app el historial del chat no se restauró igual y sin duplicados.",
        },
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it("abre sesión en worktree, commitea, termina, mergea y borra el worktree", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = path.join(ctx.tmpDir, "proyecto-wt-merge");
      fs.mkdirSync(repoPath, { recursive: true });
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoPath });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repoPath });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoPath });
      fs.writeFileSync(path.join(repoPath, "README.md"), "inicial\n", "utf8");
      execFileSync("git", ["add", "README.md"], { cwd: repoPath });
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoPath });
      execFileSync("git", ["branch", "develop"], { cwd: repoPath });

      await ctx.startPasd();
      const browser = await ctx.openApp();

      await addProjectViaUi(browser, repoPath);

      await browser.$(".pas-new-btn").click();
      await browser.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });

      await browser.$('.pas-dialog-card button[role="combobox"][aria-label="Agente"]').click();
      for (const option of await browser.$$('.pas-dialog-card [role="listbox"][aria-label="Agente"] button[role="option"]')) {
        const label = String(await browser.execute((e: HTMLElement) => (e.textContent ?? "").trim(), option));
        if (label.startsWith("Comando")) {
          await option.click();
          break;
        }
      }
      const cmdInput = await browser.$("#ns-cmd");
      await cmdInput.waitForDisplayed({ timeout: 10_000 });
      await cmdInput.setValue(FAKE_AGENT_BIN);

      const folderRadios = await browser.$$('.pas-dialog-card [aria-labelledby="ns-where-label"] button[role="radio"]');
      for (const radio of folderRadios) {
        const label = String(await browser.execute((e: HTMLElement) => (e.textContent ?? "").trim(), radio));
        if (label === "Worktree nuevo") {
          await radio.click();
          break;
        }
      }

      for (const tab of await browser.$$('.pas-ns-create-from [role="tablist"] button[role="tab"]')) {
        const label = String(await browser.execute((e: HTMLElement) => (e.textContent ?? "").trim(), tab));
        if (label === "Nombre") {
          await tab.click();
          break;
        }
      }

      const branchInput = await browser.$("#ns-wt-branch-tab");
      await branchInput.waitForDisplayed({ timeout: 10_000 });
      await browser.waitUntil(
        async () => (await branchInput.getValue()).trim().length > 0,
        { timeout: 10_000, timeoutMsg: "No se sugirió el nombre de rama del worktree." },
      );
      const baseTrigger = await browser.$('.pas-ns-base[aria-label="Desde"]');
      await browser.waitUntil(
        async () => (await readTextContent(browser, '.pas-ns-base[aria-label="Desde"]')).trim() === "main",
        { timeout: 10_000, timeoutMsg: "El selector Desde no preseleccionó main." },
      );
      await baseTrigger.click();
      await browser.waitUntil(
        async () => {
          const menuText = await readTextContent(browser, ".pas-ns-create-from [role='listbox']");
          return menuText.includes("main") && menuText.includes("develop");
        },
        { timeout: 5_000, timeoutMsg: "El desplegable Desde no listó las ramas locales." },
      );
      await baseTrigger.click();
      await branchInput.setValue("pas/e2e-merge");

      await browser.$('.pas-dialog-card button[type="submit"]').click();

      await answerTrustIfAsked(browser);
      await browser.waitUntil(
        async () =>
          browser.execute(() => document.querySelector(".pas-dialog-backdrop") === null),
        { timeout: 10_000, interval: 50 },
      );

      await waitForPaneText(browser, 0, "fake-agent listo");

      await browser.waitUntil(
        async () => {
          // Desde la cabecera mínima (2026-12-07) la rama va en la franja al pie del panel;
          // 2026-12-08 rumbo Linear §2: la fila de la barra lateral ya no tiene subtítulo con la rama.
          const paneBr = await readTextContent(browser, '.pas-pane [data-testid="pane-footer"]');
          return paneBr.includes("pas/e2e-merge");
        },
        {
          timeout: 10_000,
          timeoutMsg: "La rama del worktree no apareció en la franja del panel.",
        },
      );

      const wtPath = path.join(ctx.pasDataDir, "worktrees", "proyecto-wt-merge", "pas-e2e-merge");
      expect(fs.existsSync(wtPath)).toBe(true);

      fs.writeFileSync(path.join(wtPath, "feature.txt"), "hecho en worktree\n", "utf8");
      execFileSync("git", ["add", "feature.txt"], { cwd: wtPath });
      execFileSync("git", ["commit", "-q", "-m", "feat: e2e"], { cwd: wtPath });

      await typeLineInPane(browser, 0, "exit 0");

      await browser.waitUntil(
        async () => {
          const strip = await readTextContent(browser, ".pas-pane-exited-bar.is-worktree");
          return (
            strip.includes("1 commit que no está en main") &&
            strip.includes("Mergear y borrar")
          );
        },
        {
          timeout: 15_000,
          interval: 100,
          timeoutMsg: "No apareció la franja de worktree terminado con el resumen de la rama.",
        },
      );

      const stripButtons = await browser.$$(".pas-pane-exited-bar.is-worktree button");
      let clickedMergeAndRemove = false;
      for (const btn of stripButtons) {
        if ((await btn.getText()).trim() === "Mergear y borrar") {
          await btn.click();
          clickedMergeAndRemove = true;
          break;
        }
      }
      expect(clickedMergeAndRemove).toBe(true);

      await browser.waitUntil(
        async () =>
          !fs.existsSync(wtPath) &&
          fs.existsSync(path.join(repoPath, "feature.txt")),
        {
          timeout: 15_000,
          interval: 100,
          timeoutMsg: "Mergear y borrar no mergeó el archivo al repo principal ni borró el worktree.",
        },
      );

      const branches = execFileSync("git", ["branch", "--list", "pas/e2e-merge"], {
        cwd: repoPath,
        encoding: "utf8",
      }).trim();
      expect(branches).toBe("");
    } finally {
      await ctx.cleanup();
    }
  });

  it("borrar worktree con cambios sin commitear pide confirmación con casilla obligatoria", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = path.join(ctx.tmpDir, "proyecto-wt-loss");
      fs.mkdirSync(repoPath, { recursive: true });
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoPath });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repoPath });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoPath });
      fs.writeFileSync(path.join(repoPath, "README.md"), "inicial\n", "utf8");
      execFileSync("git", ["add", "README.md"], { cwd: repoPath });
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoPath });
      execFileSync("git", ["branch", "develop"], { cwd: repoPath });

      await ctx.startPasd();
      const browser = await ctx.openApp();

      await addProjectViaUi(browser, repoPath);

      await browser.$(".pas-new-btn").click();
      await browser.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });

      await browser.$('.pas-dialog-card button[role="combobox"][aria-label="Agente"]').click();
      for (const option of await browser.$$('.pas-dialog-card [role="listbox"][aria-label="Agente"] button[role="option"]')) {
        const label = String(await browser.execute((e: HTMLElement) => (e.textContent ?? "").trim(), option));
        if (label.startsWith("Comando")) {
          await option.click();
          break;
        }
      }
      const cmdInput = await browser.$("#ns-cmd");
      await cmdInput.waitForDisplayed({ timeout: 10_000 });
      await cmdInput.setValue(FAKE_AGENT_BIN);

      const folderRadios = await browser.$$('.pas-dialog-card [aria-labelledby="ns-where-label"] button[role="radio"]');
      for (const radio of folderRadios) {
        const label = String(await browser.execute((e: HTMLElement) => (e.textContent ?? "").trim(), radio));
        if (label === "Worktree nuevo") {
          await radio.click();
          break;
        }
      }

      for (const tab of await browser.$$('.pas-ns-create-from [role="tablist"] button[role="tab"]')) {
        const label = String(await browser.execute((e: HTMLElement) => (e.textContent ?? "").trim(), tab));
        if (label === "Nombre") {
          await tab.click();
          break;
        }
      }

      const branchInput = await browser.$("#ns-wt-branch-tab");
      await branchInput.waitForDisplayed({ timeout: 10_000 });
      await browser.waitUntil(
        async () => (await branchInput.getValue()).trim().length > 0,
        { timeout: 10_000 },
      );
      await branchInput.setValue("pas/e2e-loss");

      await browser.$('.pas-dialog-card button[type="submit"]').click();

      await answerTrustIfAsked(browser);
      await browser.waitUntil(
        async () =>
          browser.execute(() => document.querySelector(".pas-dialog-backdrop") === null),
        { timeout: 10_000, interval: 50 },
      );

      await waitForPaneText(browser, 0, "fake-agent listo");

      const wtPath = path.join(ctx.pasDataDir, "worktrees", "proyecto-wt-loss", "pas-e2e-loss");
      expect(fs.existsSync(wtPath)).toBe(true);
      fs.writeFileSync(path.join(wtPath, "pendiente.txt"), "sin commitear\n", "utf8");

      await typeLineInPane(browser, 0, "exit 0");

      await browser.waitUntil(
        async () => {
          const strip = await readTextContent(browser, ".pas-pane-exited-bar.is-worktree");
          return (
            strip.includes("1 archivo sin commitear") &&
            strip.includes("Solo borrar")
          );
        },
        {
          timeout: 15_000,
          interval: 100,
          timeoutMsg: "No apareció la franja de worktree con 1 archivo sin commitear.",
        },
      );

      const stripButtons = await browser.$$(".pas-pane-exited-bar.is-worktree button");
      for (const btn of stripButtons) {
        if ((await btn.getText()).trim() === "Solo borrar") {
          const cls = (await btn.getAttribute("class")) ?? "";
          expect(cls).not.toContain("is-primary");
          await btn.click();
          break;
        }
      }

      const confirmDialog = await browser.$('[data-dialog="worktree-confirm-remove"]');
      await confirmDialog.waitForDisplayed({ timeout: 10_000 });

      const dialogText = await readTextContent(browser, '[data-dialog="worktree-confirm-remove"]');
      expect(dialogText).toContain("Borrar el worktree pas/e2e-loss");
      expect(dialogText).toContain("pendiente.txt");

      const dangerBtn = await browser.$('[data-dialog="worktree-confirm-remove"] button.is-danger');
      expect(await dangerBtn.isEnabled()).toBe(false);
      expect(fs.existsSync(wtPath)).toBe(true);

      await browser.$("#wt-confirm-loss").click();
      await browser.waitUntil(async () => dangerBtn.isEnabled(), {
        timeout: 5_000,
        timeoutMsg: "Borrar igual no se habilitó tras marcar la casilla.",
      });

      await dangerBtn.click();

      await browser.waitUntil(
        async () =>
          !fs.existsSync(wtPath) &&
          (await browser.execute(
            () => document.querySelector('[data-dialog="worktree-confirm-remove"]') === null,
          )),
        {
          timeout: 15_000,
          interval: 100,
          timeoutMsg: "El worktree no se borró tras confirmar con la casilla.",
        },
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it("agrega proyecto sugerido, abre en editor falso desde menú y terminal (Ctrl+click), y salta con Ctrl+K", async () => {
    const ctx = new E2EContext();
    try {
      const discoverRoot = path.join(ctx.tmpDir, "mis-proyectos");
      const suggestedRepo = path.join(discoverRoot, "pockt-demo");
      fs.mkdirSync(path.join(suggestedRepo, "lib"), { recursive: true });
      execFileSync("git", ["init", "-q"], { cwd: suggestedRepo });
      const dartFile = path.join(suggestedRepo, "lib", "export.dart");
      fs.writeFileSync(dartFile, "void exportCsv() {}\n", "utf8");

      const { editorPath, logPath } = ctx.createFakeEditor("code");
      ctx.createFakeAgentAlias("claude");
      ctx.writeConfig(
        [
          `editor = ${JSON.stringify(editorPath)}`,
          `discover_dirs = [${JSON.stringify(discoverRoot)}]`,
        ].join("\n") + "\n",
      );

      await ctx.startPasd();
      const browser = await ctx.openApp();

      // 1. Agregar proyecto sugerido sin escribir ruta.
      await setSidebarMode(browser, "project");
      await browser.$(".pas-add-project").click();
      const suggestedRow = await browser.$(`[data-discovered-path="${suggestedRepo}"]`);
      await suggestedRow.waitForDisplayed({ timeout: 10_000 });
      await suggestedRow.click();

      const submitBtn = await browser.$('.pas-dialog-card button[type="submit"]');
      expect((await submitBtn.getText()).trim()).toBe("Agregar 1 proyecto");
      await submitBtn.click();
      await browser.waitUntil(
        async () =>
          browser.execute(() => document.querySelector(".pas-dialog-backdrop") === null),
        { timeout: 10_000, interval: 50 },
      );

      await setSidebarMode(browser, "project");
      await browser.waitUntil(
        async () => (await readTextContent(browser, ".pas-sidebar")).includes("pockt-demo"),
        { timeout: 10_000, timeoutMsg: "El proyecto sugerido no apareció en la sidebar." },
      );

      // 2. Abrir en el editor desde el menú contextual del proyecto.
      const famBtn = await browser.$(".pas-sidebar .pas-fam");
      await famBtn.click({ button: "right" });
      await browser.$(".pas-project-menu").waitForDisplayed({ timeout: 10_000 });
      const menuItems = await browser.$$(".pas-project-menu .pas-menu-item");
      let clickedOpenEditor = false;
      for (const item of menuItems) {
        if ((await item.getText()).includes("Abrir en el editor")) {
          await item.click();
          clickedOpenEditor = true;
          break;
        }
      }
      expect(clickedOpenEditor).toBe(true);

      const canonRepo = fs.realpathSync(suggestedRepo);
      await browser.waitUntil(
        async () =>
          fs.existsSync(logPath) &&
          fs.readFileSync(logPath, "utf8").includes(canonRepo),
        {
          timeout: 10_000,
          interval: 100,
          timeoutMsg: "El lanzador falso no registró la apertura del proyecto en el editor.",
        },
      );

      // 3. Abrir sesión de terminal, imprimir lib/export.dart:42 y hacer Ctrl+click.
      await browser.$(".pas-new-btn").click();
      await browser.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      await browser.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(browser);
      await browser.waitUntil(
        async () =>
          browser.execute(() => document.querySelector(".pas-dialog-backdrop") === null),
        { timeout: 10_000, interval: 50 },
      );
      await waitForPaneText(browser, 0, "fake-agent listo");
      const firstSessionId = await browser.$(".pas-pane").getAttribute("data-session-id");
      expect(firstSessionId).toBeTruthy();

      // Enviar la línea vía pas CLI (evita mapeo de teclado XKB en WebKitWebDriver para '/' y ':').
      execFileSync(PAS_CLI_BIN, ["send", firstSessionId!, "echo lib/export.dart:42"], {
        env: { ...process.env, PAS_SOCKET: ctx.socketPath },
        stdio: ["ignore", "pipe", "pipe"],
      });
      await waitForPaneText(browser, 0, "\nlib/export.dart:42");

      // Ubicar las coordenadas de lib/export.dart:42 en la grilla de xterm y simular Ctrl+hover.
      const coords = await browser.execute(() => {
        const pane = document.querySelector(".pas-pane");
        const screen = pane?.querySelector(".xterm-screen") as HTMLElement | null;
        const host = pane?.querySelector(".pas-terminal-host") as
          | (HTMLDivElement & { __pasReadBuffer?: () => string })
          | null;
        if (!screen || !host?.__pasReadBuffer) return null;
        const cols = Number.parseInt(pane?.getAttribute("data-cols") ?? "", 10);
        const rows = Number.parseInt(pane?.getAttribute("data-rows") ?? "", 10);
        if (!cols || !rows) return null;
        const lines = host.__pasReadBuffer().split("\n");
        let targetRow = -1;
        let targetCol = -1;
        for (let r = lines.length - 1; r >= 0; r -= 1) {
          const idx = lines[r].indexOf("lib/export.dart:42");
          if (idx !== -1 && !lines[r].includes("echo ")) {
            targetRow = r;
            targetCol = idx;
            break;
          }
        }
        if (targetRow === -1) return null;
        const rect = screen.getBoundingClientRect();
        const cellW = rect.width / cols;
        const cellH = rect.height / rows;
        return {
          x: rect.left + (targetCol + 4) * cellW,
          y: rect.top + (targetRow + 0.5) * cellH,
        };
      });
      expect(coords).not.toBeNull();

      await browser.execute((pt: { x: number; y: number }) => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Control", ctrlKey: true, bubbles: true }));
        const target =
          (document.elementFromPoint(pt.x, pt.y) as HTMLElement | null) ??
          document.querySelector(".pas-pane .xterm-screen");
        target?.dispatchEvent(
          new MouseEvent("mousemove", {
            clientX: pt.x,
            clientY: pt.y,
            ctrlKey: true,
            bubbles: true,
          }),
        );
      }, coords!);

      await browser.waitUntil(
        async () => browser.$(".pas-term-tip").isExisting(),
        {
          timeout: 10_000,
          interval: 100,
          timeoutMsg: "No apareció el tooltip de Ctrl+click al pasar sobre la ruta de la terminal.",
        },
      );

      await browser.execute((pt: { x: number; y: number }) => {
        const target =
          (document.elementFromPoint(pt.x, pt.y) as HTMLElement | null) ??
          document.querySelector(".pas-pane .xterm-screen");
        target?.dispatchEvent(
          new MouseEvent("mousedown", {
            clientX: pt.x,
            clientY: pt.y,
            ctrlKey: true,
            button: 0,
            bubbles: true,
          }),
        );
        target?.dispatchEvent(
          new MouseEvent("mouseup", {
            clientX: pt.x,
            clientY: pt.y,
            ctrlKey: true,
            button: 0,
            bubbles: true,
          }),
        );
        target?.dispatchEvent(
          new MouseEvent("click", {
            clientX: pt.x,
            clientY: pt.y,
            ctrlKey: true,
            button: 0,
            bubbles: true,
          }),
        );
        window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", ctrlKey: false, bubbles: true }));
      }, coords!);

      const canonFile = fs.realpathSync(dartFile);
      await browser.waitUntil(
        async () =>
          fs.existsSync(logPath) &&
          fs.readFileSync(logPath, "utf8").includes(`-g ${canonFile}:42`),
        {
          timeout: 10_000,
          interval: 100,
          timeoutMsg: `El lanzador falso no recibió -g ${canonFile}:42 tras Ctrl+click en la terminal.`,
        },
      );

      // 4. Abrir una segunda sesión (con título distinto) y volver a la primera usando Ctrl+K.
      await browser.$(".pas-new-btn").click();
      await browser.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      await browser.$(".pas-dialog-card button.pas-ns-adv-btn").click();
      const titleInput = await browser.$("#ns-title");
      await titleInput.waitForDisplayed({ timeout: 10_000 });
      await titleInput.setValue("segunda-sesion");
      await browser.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(browser);
      await browser.waitUntil(
        async () =>
          browser.execute(() => document.querySelector(".pas-dialog-backdrop") === null),
        { timeout: 10_000, interval: 50 },
      );

      await browser.waitUntil(
        async () => (await browser.$$(".pas-tab")).length === 2,
        { timeout: 10_000, timeoutMsg: "No se abrió la segunda pestaña." },
      );

      // Abrir paleta con Ctrl+K.
      await browser.execute(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
        );
      });
      const paletteInput = await browser.$(".pas-pal-q");
      await paletteInput.waitForDisplayed({ timeout: 5_000 });

      // Buscar la primera sesión por subsecuencia ("cl pk") y presionar Enter.
      await paletteInput.setValue("cl pk");
      await browser.waitUntil(
        async () =>
          browser.execute(
            (id: string) =>
              document
                .querySelector('[data-palette-index="0"]')
                ?.getAttribute("data-palette-id") === `session:${id}`,
            firstSessionId!,
          ),
        {
          timeout: 5_000,
          timeoutMsg: "La primera sesión no quedó primera en la paleta Ctrl+K.",
        },
      );
      await paletteInput.addValue("\uE007");

      await browser.waitUntil(
        async () => {
          const state = await browser.execute(() => {
            const palExists = document.querySelector(".pas-pal") !== null;
            const visiblePanes = Array.from(
              document.querySelectorAll<HTMLElement>(".pas-pane.is-focused"),
            ).filter((el) => el.offsetParent !== null);
            const activeTabText =
              document.querySelector(".pas-tab.is-active")?.textContent ?? "";
            return {
              palExists,
              focusedId: visiblePanes[0]?.getAttribute("data-session-id") ?? null,
              activeTabText,
            };
          });
          return !state.palExists && state.focusedId === firstSessionId;
        },
        {
          timeout: 10_000,
          interval: 100,
          timeoutMsg: "Ctrl+K no enfocó la primera sesión al presionar Enter.",
        },
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it("muestra grupos por estado en la barra lateral y recuerda el modo Proyecto al reiniciar", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-estados");
      await ctx.startPasd();
      const browser1 = await ctx.openApp();

      await addProjectViaUi(browser1, repoPath);

      // Abrir dos sesiones falsas.
      await openFakeAgentSessionViaUi(browser1);
      await waitForPaneText(browser1, 0, "fake-agent listo");
      const firstId = await browser1.$(".pas-pane").getAttribute("data-session-id");
      expect(firstId).toBeTruthy();

      await openFakeAgentSessionViaUi(browser1);
      await waitForPaneText(browser1, 1, "fake-agent listo");
      const panes = await browser1.$$(".pas-pane");
      const secondId = await panes[1].getAttribute("data-session-id");
      expect(secondId).toBeTruthy();

      // Poner una en waiting y otra en running mediante hooks.
      execFileSync(PAS_CLI_BIN, ["hook", "claude", "PermissionRequest"], {
        env: { ...process.env, PAS_SESSION_ID: firstId!, PAS_SOCKET: ctx.socketPath },
        input: "{}",
        stdio: ["pipe", "pipe", "pipe"],
      });
      execFileSync(PAS_CLI_BIN, ["hook", "claude", "UserPromptSubmit"], {
        env: { ...process.env, PAS_SESSION_ID: secondId!, PAS_SOCKET: ctx.socketPath },
        input: "{}",
        stdio: ["pipe", "pipe", "pipe"],
      });

      await browser1.waitUntil(
        async () => {
          const text = await readTextContent(browser1, ".pas-sidebar");
          return /Te necesitan\s*1/.test(text) && /Trabajando\s*1/.test(text);
        },
        {
          timeout: 10_000,
          timeoutMsg: "El modo Estado no mostró 'Te necesitan 1' y 'Trabajando 1'.",
        },
      );

      // Cambiar a modo Proyecto y esperar que se persista en gui-layout.json antes de reiniciar.
      await setSidebarMode(browser1, "project");
      await browser1.waitUntil(
        async () => {
          if (!fs.existsSync(ctx.layoutFile)) return false;
          return fs.readFileSync(ctx.layoutFile, "utf8").includes('"sidebarMode":"project"');
        },
        { timeout: 10_000, interval: 50 },
      );

      await ctx.closeApp();
      const browser2 = await ctx.openApp();
      await browser2.$(".pas-sidebar").waitForDisplayed({ timeout: 10_000 });
      expect(await getSidebarMode(browser2)).toBe("project");
    } finally {
      await ctx.cleanup();
    }
  });

  it("vista Todos muestra tarjetas por estado, aprueba permiso desde tarjeta y Ctrl+K tecla 2 enfoca segunda pestaña", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-todos");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [
        {
          type: "permission",
          title: "Claude quiere correr un comando",
          detail: "npm test",
          after_allow: "Todo ok.",
        },
      ]);
      await ctx.startPasd();
      const browser = await ctx.openApp();
      await addProjectViaUi(browser, repoPath);

      // Pestaña 1: chat con fake-acp-agent pidiendo permiso.
      await browser.$(".pas-new-btn").click();
      await browser.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      for (const r of await browser.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) {
        if ((await r.getText()).trim() === "Chat") {
          await r.click();
          break;
        }
      }
      await browser.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(browser);
      await browser.$(".pas-chat-pane").waitForDisplayed({ timeout: 10_000 });
      const ta = await browser.$(".pas-chat-ta");
      await ta.click();
      await ta.setValue("Corré los tests");
      await browser.$(".pas-chat-send").waitForEnabled({ timeout: 10_000 });
      await browser.keys(["\uE007"]);
      await browser.waitUntil(async () => browser.$(".pas-chat-perm").isExisting(), {
        timeout: 15_000,
      });

      // Pestaña 2: terminal corriendo fake-agent.
      await openFakeAgentSessionViaUi(browser);
      await waitForPaneText(browser, 0, "fake-agent listo");
      const panes = await browser.$$(".pas-pane");
      const secondId = await panes[1].getAttribute("data-session-id");
      expect(secondId).toBeTruthy();

      // Abrir vista Todos (Ctrl+Shift+A).
      await browser.execute(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "A",
            ctrlKey: true,
            shiftKey: true,
            bubbles: true,
          }),
        );
      });
      await browser.$(".pas-ov").waitForDisplayed({ timeout: 10_000 });

      // Media pantalla (800 px): ningún botón ni encabezado de columna se parte en dos líneas.
      await browser.setWindowSize(800, 900);
      await browser.waitUntil(
        async () =>
          browser.execute(() => {
            const els = document.querySelectorAll<HTMLElement>(
              ".pas-ov-seg button, .pas-ov-win-btn, .pas-ov-colh, .pas-ov-markall, .pas-ov-btn",
            );
            const bad = [...els].filter((el) => {
              const lh = parseFloat(getComputedStyle(el).lineHeight) || 18;
              const pad =
                parseFloat(getComputedStyle(el).paddingTop) +
                parseFloat(getComputedStyle(el).paddingBottom);
              return el.getBoundingClientRect().height - pad >= lh * 1.6;
            });
            (window as unknown as { __pasBad?: string }).__pasBad = bad
              .map((el) => `${el.className}: ${el.textContent}`)
              .join(" | ");
            return bad.length === 0;
          }),
        { timeout: 5_000 },
      ).catch(async () => {
        const bad = await browser.execute(
          () => (window as unknown as { __pasBad?: string }).__pasBad ?? "",
        );
        throw new Error(`a 800 px se parten en dos líneas: ${bad}`);
      });
      await browser.setWindowSize(1200, 900);

      // La tarjeta de permiso aparece en Te necesita.
      await browser.waitUntil(
        async () =>
          browser.$('[data-overview-col="needs"] .pas-ov-card.is-need').isExisting(),
        { timeout: 10_000 },
      );

      // La tarjeta lleva a la Bandeja; aprobar ahí la saca de Te necesita.
      await browser.$('[data-testid="overview-answer-in-inbox"]').click();
      await browser.$('[data-testid="inbox-detail"] .pas-chat-perm-actions .pas-btn').click();
      await browser.waitUntil(
        async () => browser.execute(() => !document.querySelector('[data-testid="inbox-row"][data-group="waiting"]')),
        { timeout: 10_000, timeoutMsg: "el permiso respondido sigue en la Bandeja" },
      );
      await browser.$(".pas-nav-item*=Todos").click();
      await browser.waitUntil(
        async () =>
          !(await browser
            .$('[data-overview-col="needs"] .pas-ov-card.is-need')
            .isExisting()),
        { timeout: 10_000 },
      );

      // Ctrl+K y tecla 2 enfoca la segunda pestaña.
      await browser.execute(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
        );
      });
      await browser.$(".pas-pal").waitForDisplayed({ timeout: 5_000 });
      await browser.keys(["2"]);
      await browser.waitUntil(
        async () =>
          browser.execute((expectedId: string) => {
            const palExists = document.querySelector(".pas-pal") !== null;
            const ovExists = document.querySelector(".pas-ov") !== null;
            const activeTab = document.querySelector(".pas-tab.is-active");
            const activePane = document.querySelector(
              `.pas-pane[data-session-id="${expectedId}"]`,
            ) as HTMLElement | null;
            return !palExists && !ovExists && Boolean(activeTab) && Boolean(activePane?.offsetParent);
          }, secondId!),
        { timeout: 10_000 },
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it("envía mensaje en cola si el usuario aprieta Enter inmediatamente al abrir el chat (sin waitForEnabled)", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-cola");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [
        {
          type: "permission",
          title: "Claude quiere correr un comando",
          detail: "echo hola",
          after_allow: "Listo.",
        },
      ]);
      await ctx.startPasd();
      const browser = await ctx.openApp();
      await addProjectViaUi(browser, repoPath);

      await browser.$(".pas-new-btn").click();
      await browser.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      for (const r of await browser.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) {
        if ((await r.getText()).trim() === "Chat") {
          await r.click();
          break;
        }
      }
      await browser.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(browser);
      await browser.$(".pas-chat-pane").waitForDisplayed({ timeout: 10_000 });

      const ta = await browser.$(".pas-chat-ta");
      await ta.click();
      await ta.setValue("Mensaje inmediato");
      await browser.keys(["\uE007"]);

      await browser.waitUntil(
        async () => {
          const feed = await readTextContent(browser, ".pas-chat-feed");
          const perm = await browser.$(".pas-chat-perm").isExisting();
          return feed.includes("Mensaje inmediato") && perm;
        },
        { timeout: 15_000, interval: 100 },
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it("ventanas aparte A y B: aprueba permiso desde A, no duplica al reabrir y click en B enfoca en principal", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-ventanas");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [
        {
          type: "permission",
          title: "Claude quiere correr un comando",
          detail: "npm test",
          after_allow: "Todo ok.",
        },
      ]);
      await ctx.startPasd();
      const browser = await ctx.openApp();
      await addProjectViaUi(browser, repoPath);

      // 1) Chat pidiendo permiso.
      await browser.$(".pas-new-btn").click();
      await browser.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      for (const r of await browser.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) {
        if ((await r.getText()).trim() === "Chat") {
          await r.click();
          break;
        }
      }
      await browser.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(browser);
      await browser.$(".pas-chat-pane").waitForDisplayed({ timeout: 10_000 });
      const ta = await browser.$(".pas-chat-ta");
      await ta.click();
      await ta.setValue("Corré los tests");
      await browser.keys(["\uE007"]);
      await browser.waitUntil(async () => browser.$(".pas-chat-perm").isExisting(), {
        timeout: 15_000,
      });

      // 2) Terminal fake-agent en segunda pestaña.
      await openFakeAgentSessionViaUi(browser);
      await waitForPaneText(browser, 0, "fake-agent listo");
      const panes = await browser.$$(".pas-pane");
      const termSessionId = await panes[1].getAttribute("data-session-id");
      expect(termSessionId).toBeTruthy();

      // Abrir vista Todos en principal.
      await browser.execute(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "A", ctrlKey: true, shiftKey: true, bubbles: true }),
        );
      });
      await browser.$(".pas-ov").waitForDisplayed({ timeout: 10_000 });

      const initialHandles = await browser.getWindowHandles();
      expect(initialHandles).toHaveLength(1);
      const mainHandle = initialHandles[0];

      // Abrir ventana aparte A (todos).
      await browser.$('[data-testid="overview-open-todos-win"]').click();
      let handlesAfterA: string[] = [];
      await browser.waitUntil(
        async () => {
          handlesAfterA = await browser.getWindowHandles();
          return handlesAfterA.length === 2;
        },
        { timeout: 10_000 },
      );
      const todosHandle = handlesAfterA.find((h) => h !== mainHandle)!;
      expect(todosHandle).toBeTruthy();

      // Abrir A otra vez desde principal no duplica la ventana.
      await browser.switchToWindow(mainHandle);
      await browser.$('[data-testid="overview-open-todos-win"]').click();
      await browser.pause(300);
      expect(await browser.getWindowHandles()).toHaveLength(2);

      // Aprobar el permiso desde A y ver que sale de "Te necesita" en principal.
      await browser.switchToWindow(todosHandle);
      await browser.$(".pas-ov-card .pas-ov-btn.is-primary").waitForDisplayed({ timeout: 10_000 });
      await browser.$(".pas-ov-card .pas-ov-btn.is-primary").click();

      await browser.switchToWindow(mainHandle);
      await browser.waitUntil(
        async () => {
          const needs = await readTextContent(browser, '[data-overview-col="needs"]');
          return !needs.includes("Permitir una vez");
        },
        { timeout: 10_000 },
      );

      // Abrir Mini ventana B desde el menú de "Ventana aparte".
      await browser.$('[data-testid="overview-win-menu-btn"]').click();
      await browser.$('[data-testid="overview-open-mini-win"]').click();
      let handlesAfterB: string[] = [];
      await browser.waitUntil(
        async () => {
          handlesAfterB = await browser.getWindowHandles();
          return handlesAfterB.length === 3;
        },
        { timeout: 10_000 },
      );
      const miniHandle = handlesAfterB.find((h) => h !== mainHandle && h !== todosHandle)!;
      expect(miniHandle).toBeTruthy();

      // Click en la fila de la terminal en B enfoca esa sesión en principal.
      await browser.switchToWindow(miniHandle);
      await browser.waitUntil(
        async () =>
          browser.execute((expectedId: string) => {
            const row = document.querySelector(
              `.pas-mini-row[data-session-id="${expectedId}"]`,
            ) as HTMLElement | null;
            if (!row || !row.offsetParent) return false;
            row.click();
            return true;
          }, termSessionId!),
        { timeout: 10_000 },
      );

      await browser.switchToWindow(mainHandle);
      await browser.waitUntil(
        async () =>
          browser.execute((expectedId: string) => {
            const ovExists = document.querySelector(".pas-ov") !== null;
            const activePane = document.querySelector(
              `.pas-pane[data-session-id="${expectedId}"]`,
            ) as HTMLElement | null;
            return !ovExists && Boolean(activePane?.offsetParent);
          }, termSessionId!),
        { timeout: 10_000 },
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it("checkpoints: deshacer turno, rehacer y alerta rosa por edición manual", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-checkpoints");
      const appFile = path.join(repoPath, "src", "app.ts");
      fs.mkdirSync(path.dirname(appFile), { recursive: true });
      fs.writeFileSync(appFile, "export const v = 1;\n", "utf8");
      execFileSync("git", ["add", "."], { cwd: repoPath, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "base"], { cwd: repoPath, stdio: "ignore" });

      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [
        { type: "tool", title: "Editó src/app.ts", status: "completed" },
        {
          type: "diff",
          path: "src/app.ts",
          old_text: "export const v = 1;\n",
          new_text: "export const v = 2;\n",
          write_disk: true,
        },
        { type: "text", text: "Listo." },
      ]);

      await ctx.startPasd();
      const browser = await ctx.openApp();

      await addProjectViaUi(browser, repoPath);

      await browser.$(".pas-new-btn").click();
      await browser.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      const modeRadios = await browser.$$(
        '.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]',
      );
      for (const radio of modeRadios) {
        if ((await radio.getText()).trim() === "Chat") {
          await radio.click();
          break;
        }
      }
      await browser.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(browser);
      await browser.waitUntil(
        async () =>
          browser.execute(() => document.querySelector(".pas-dialog-backdrop") === null),
        { timeout: 10_000, interval: 50 },
      );

      await browser.$(".pas-chat-pane").waitForDisplayed({ timeout: 10_000 });
      const composer = await browser.$(".pas-chat-ta");
      await composer.click();
      await composer.setValue("Cambiá v a 2");
      await browser.$(".pas-chat-send").waitForEnabled({ timeout: 10_000 });
      await browser.keys(["\uE007"]);

      await browser.waitUntil(
        async () => (await readTextContent(browser, ".pas-chat-feed")).includes("Listo."),
        { timeout: 10_000 },
      );
      await browser.waitUntil(async () => (await readTextContent(browser, ".pas-chat-feed")).includes("Deshacer turno"), { timeout: 10_000, timeoutMsg: "falta 'Deshacer turno' al final del turno" });
      expect(fs.readFileSync(appFile, "utf8")).toBe("export const v = 2;\n");

      // Deshacer turno
      await clickButtonByText(browser, "Deshacer turno");
      await browser.$(".pas-undo-dlg").waitForDisplayed({ timeout: 10_000 });
      await browser.$('[data-testid="undo-confirm-btn"]').click();
      await browser.waitUntil(
        async () =>
          browser.execute(() => document.querySelector(".pas-undo-dlg") === null),
        { timeout: 10_000, interval: 50 },
      );
      expect(fs.readFileSync(appFile, "utf8")).toBe("export const v = 1;\n");
      await browser.$(".pas-redo-bar").waitForDisplayed({ timeout: 10_000 });

      // Rehacer
      await browser.$(".pas-redo-bar button").click();
      await browser.$(".pas-undo-dlg").waitForDisplayed({ timeout: 10_000 });
      await browser.$('[data-testid="undo-confirm-btn"]').click();
      await browser.waitUntil(
        async () =>
          browser.execute(() => document.querySelector(".pas-undo-dlg") === null),
        { timeout: 10_000, interval: 50 },
      );
      expect(fs.readFileSync(appFile, "utf8")).toBe("export const v = 2;\n");

      // Edición manual posterior -> alerta rosa visible
      fs.writeFileSync(appFile, "export const v = 99;\n", "utf8");
      await clickButtonByText(browser, "Deshacer turno");
      await browser.$(".pas-undo-dlg").waitForDisplayed({ timeout: 10_000 });
      await browser.$('[data-testid="undo-manual-alert"]').waitForDisplayed({ timeout: 10_000 });
    } finally {
      await ctx.cleanup();
    }
  });

  it("notas en diff: crea dos notas, doble click en Enviar no duplica, editar reenvía solo esa y A otra sesión escribe en terminal", async () => {
    const ctx = new E2EContext();
    try {
      const repoPath = ctx.createGitRepo("proyecto-notas");
      const appFile = path.join(repoPath, "src", "app.ts");
      fs.mkdirSync(path.dirname(appFile), { recursive: true });
      fs.writeFileSync(appFile, "export const a = 1;\nexport const b = 2;\n", "utf8");
      execFileSync("git", ["add", "."], { cwd: repoPath, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "base"], { cwd: repoPath, stdio: "ignore" });

      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [
        { type: "tool", title: "Editó src/app.ts", status: "completed" },
        {
          type: "diff",
          path: "src/app.ts",
          old_text: "export const a = 1;\nexport const b = 2;\n",
          new_text: "export const a = 10;\nexport const b = 20;\n",
          write_disk: true,
        },
        { type: "text", text: "Listo." },
      ]);

      await ctx.startPasd();
      const browser = await ctx.openApp();
      await addProjectViaUi(browser, repoPath);

      // Abrir terminal fake-agent primero (idle) para probar "A otra sesión…"
      await openFakeAgentSessionViaUi(browser);
      await waitForPaneText(browser, 0, "fake-agent listo");

      // Abrir sesión Chat
      await browser.$(".pas-new-btn").click();
      await browser.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      for (const r of await browser.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) {
        if ((await r.getText()).trim() === "Chat") {
          await r.click();
          break;
        }
      }
      await browser.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(browser);
      await browser.waitUntil(
        async () =>
          browser.execute(() => document.querySelector(".pas-dialog-backdrop") === null),
        { timeout: 10_000, interval: 50 },
      );

      await browser.$(".pas-chat-pane").waitForDisplayed({ timeout: 10_000 });
      const ta = await browser.$(".pas-chat-ta");
      await ta.click();
      await ta.setValue("Cambiá a y b");
      await browser.$(".pas-chat-send").waitForEnabled({ timeout: 10_000 });
      await browser.keys(["\uE007"]);

      await browser.waitUntil(
        async () => (await readTextContent(browser, ".pas-chat-feed")).includes("Listo."),
        { timeout: 10_000 },
      );

      // Abrir Cambios
      await browser.$('.pas-chat-pane [data-testid="header-changes-btn"]').click();
      await browser.$('[data-testid="changes-view"]').waitForDisplayed({ timeout: 10_000 });

      const addButtons = await browser.$$(".pas-diff-addn");
      expect(addButtons.length).toBeGreaterThanOrEqual(2);

      // Crear nota 1 en primera línea agregada
      await browser.execute(() => {
        const btns = document.querySelectorAll(".pas-diff-addn");
        (btns[2] as HTMLElement)?.click();
      });
      await browser.$('[data-testid="note-draft"] textarea').waitForDisplayed({ timeout: 5_000 });
      await browser.$('[data-testid="note-draft"] textarea').setValue("Primera nota");
      await browser.$('[data-testid="save-note-btn"]').click();
      await browser.waitUntil(
        async () => (await browser.$$(".pas-note:not(.is-edit)")).length === 1,
        { timeout: 5_000 },
      );

      // Crear nota 2 en segunda línea agregada
      await browser.execute(() => {
        const btns = document.querySelectorAll(".pas-diff-addn");
        (btns[3] as HTMLElement)?.click();
      });
      await browser.$('[data-testid="note-draft"] textarea').waitForDisplayed({ timeout: 5_000 });
      await browser.$('[data-testid="note-draft"] textarea').setValue("Segunda nota");
      await browser.$('[data-testid="save-note-btn"]').click();
      await browser.waitUntil(
        async () => (await browser.$$(".pas-note:not(.is-edit)")).length === 2,
        { timeout: 5_000 },
      );

      // Doble click en Enviar al agente -> un solo bloque en el compositor
      await browser.$('[data-testid="send-notes-btn"]').doubleClick();
      await browser.$(".pas-chat-ta").waitForDisplayed({ timeout: 10_000 });
      const composerVal = await browser.$(".pas-chat-ta").getValue();
      const headerMatches = composerVal.match(/Revisé tus cambios y dejé estas notas:/g) ?? [];
      expect(headerMatches).toHaveLength(1);
      expect(composerVal).toContain("Primera nota");
      expect(composerVal).toContain("Segunda nota");

      // Volver a Cambios y verificar ambas marcadas "enviada"
      await browser.$('.pas-chat-pane [data-testid="header-changes-btn"]').click();
      await browser.$('[data-testid="changes-view"]').waitForDisplayed({ timeout: 10_000 });
      await browser.waitUntil(
        async () => (await browser.$$(".pas-note-sent")).length === 2,
        { timeout: 5_000 },
      );

      // Editar la primera nota -> vuelve pendiente -> Enviar manda solo esa
      await browser.$$('.pas-note button[aria-label="Editar nota"]')[0].click();
      await browser.$(".pas-note.is-edit textarea").waitForDisplayed({ timeout: 5_000 });
      await browser.$(".pas-note.is-edit textarea").setValue("Nota editada");
      await browser.$(".pas-note.is-edit button:not(.is-ghost)").click();
      await browser.waitUntil(
        async () => (await browser.$$(".pas-note-sent")).length === 1,
        { timeout: 5_000 },
      );

      await browser.$('[data-testid="send-notes-btn"]').click();
      await browser.$(".pas-chat-ta").waitForDisplayed({ timeout: 10_000 });
      const afterEditVal = await browser.$(".pas-chat-ta").getValue();
      const blocks = afterEditVal.split("Revisé tus cambios y dejé estas notas:");
      expect(blocks).toHaveLength(3);
      expect(blocks[2]).toContain("Nota editada");
      expect(blocks[2]).not.toContain("Segunda nota");

      // Editar segunda nota para enviarla "A otra sesión…" (a la terminal fake-agent)
      await browser.$('.pas-chat-pane [data-testid="header-changes-btn"]').click();
      await browser.$('[data-testid="changes-view"]').waitForDisplayed({ timeout: 10_000 });
      await browser.$$('.pas-note button[aria-label="Editar nota"]')[1].click();
      await browser.$(".pas-note.is-edit textarea").waitForDisplayed({ timeout: 5_000 });
      await browser.$(".pas-note.is-edit textarea").setValue("Para la terminal");
      await browser.$(".pas-note.is-edit button:not(.is-ghost)").click();
      await browser.waitUntil(
        async () => (await browser.$$(".pas-note-sent")).length === 1,
        { timeout: 5_000 },
      );

      await browser.$('button[aria-label="Opciones de envío"]').click();
      const menuItems = await browser.$$(".pas-send-mi");
      for (const item of menuItems) {
        if ((await item.getText()).includes("A otra sesión")) {
          await item.click();
          break;
        }
      }
      await browser.$(".pas-picker-dlg").waitForDisplayed({ timeout: 5_000 });
      await browser.$(".pas-picker-row").click();

      await waitForPaneText(browser, 0, "Para la terminal");
    } finally {
      await ctx.cleanup();
    }
  });
});
