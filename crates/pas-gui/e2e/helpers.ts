import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { remote, type Browser } from "webdriverio";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "../../..");
export const E2E_TARGET_DEBUG = path.join(REPO_ROOT, "target/e2e/debug");
export const PAS_GUI_BIN = path.join(E2E_TARGET_DEBUG, "pas-gui");
export const PASD_BIN = path.join(E2E_TARGET_DEBUG, "pasd");
export const PAS_CLI_BIN = path.join(E2E_TARGET_DEBUG, "pas");
export const FAKE_AGENT_BIN = path.join(E2E_TARGET_DEBUG, "fake-agent");
export const FAKE_ACP_AGENT_BIN = path.join(E2E_TARGET_DEBUG, "fake-acp-agent");
export const TAURI_DRIVER_BIN =
  process.env.TAURI_DRIVER_BIN || path.join(os.homedir(), ".cargo/bin/tauri-driver");
export const NATIVE_DRIVER_BIN =
  process.env.WEBKIT_WEBDRIVER_BIN || "/usr/bin/WebKitWebDriver";

function ensurePrerequisites() {
  const required = [
    ["pas-gui", PAS_GUI_BIN],
    ["pasd", PASD_BIN],
    ["pas", PAS_CLI_BIN],
    ["fake-agent", FAKE_AGENT_BIN],
    ["fake-acp-agent", FAKE_ACP_AGENT_BIN],
    ["tauri-driver", TAURI_DRIVER_BIN],
    ["WebKitWebDriver", NATIVE_DRIVER_BIN],
  ] as const;
  for (const [label, binPath] of required) {
    if (!fs.existsSync(binPath)) {
      throw new Error(
        `No se encontró ${label} en ${binPath}. Corré \`npm run e2e\` para compilar target/e2e.`,
      );
    }
  }
}
function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("No se pudo obtener un puerto TCP libre."));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sendSignal(pid: number, signal: NodeJS.Signals) {
  // Como lanzamos con detached: true, -pid apunta exactamente al process group del proceso hijo.
  try {
    process.kill(-pid, signal);
  } catch {
    // El grupo puede no existir si ya salió.
  }
  try {
    process.kill(pid, signal);
  } catch {
    // El proceso ya salió.
  }
}

async function terminateProcessByPid(pid: number, timeoutMs = 4_000): Promise<void> {
  if (!isPidAlive(pid)) return;
  sendSignal(pid, "SIGTERM");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return;
    await sleep(50);
  }
  if (isPidAlive(pid)) {
    sendSignal(pid, "SIGKILL");
    const killDeadline = Date.now() + 1_000;
    while (Date.now() < killDeadline && isPidAlive(pid)) {
      await sleep(50);
    }
  }
}

async function waitForUnixSocket(socketPath: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(socketPath)) {
      const ok = await new Promise<boolean>((resolve) => {
        const client = net.createConnection(socketPath);
        client.once("connect", () => {
          client.destroy();
          resolve(true);
        });
        client.once("error", () => {
          client.destroy();
          resolve(false);
        });
      });
      if (ok) return;
    }
    await sleep(50);
  }
  throw new Error(`pasd no escuchó en ${socketPath} dentro de ${timeoutMs} ms.`);
}

async function waitForTcpPort(port: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const client = net.createConnection({ host: "127.0.0.1", port });
      client.once("connect", () => {
        client.destroy();
        resolve(true);
      });
      client.once("error", () => {
        client.destroy();
        resolve(false);
      });
    });
    if (ok) return;
    await sleep(50);
  }
  throw new Error(`tauri-driver no escuchó en 127.0.0.1:${port} dentro de ${timeoutMs} ms.`);
}

export interface E2EContextOptions {
  pasdBinOverride?: string;
  extraPathDir?: string;
}

export class E2EContext {
  readonly tmpDir: string;
  readonly homeDir: string;
  readonly socketPath: string;
  readonly xdgDataHome: string;
  readonly xdgConfigHome: string;
  readonly pasDataDir: string;
  readonly layoutFile: string;
  private readonly pasdBinOverride?: string;
  private extraPathDirs: string[] = [];

  private pasdProc: ChildProcess | null = null;
  private pasdPid: number | null = null;
  private driverProc: ChildProcess | null = null;
  private driverPid: number | null = null;
  private browser: Browser | null = null;
  private signalHandler: (() => void) | null = null;
  private cleanedUp = false;

  constructor(opts: E2EContextOptions = {}) {
    ensurePrerequisites();
    this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pas-e2e-"));
    this.homeDir = path.join(this.tmpDir, "home");
    this.socketPath = path.join(this.tmpDir, "pas.sock");
    this.xdgDataHome = path.join(this.tmpDir, "xdg-data");
    this.xdgConfigHome = path.join(this.tmpDir, "xdg-config");
    this.pasDataDir = path.join(this.xdgDataHome, "pas");
    this.layoutFile = path.join(this.pasDataDir, "gui-layout.json");
    this.pasdBinOverride = opts.pasdBinOverride;
    if (opts.extraPathDir) {
      this.extraPathDirs.push(opts.extraPathDir);
    }
    fs.mkdirSync(this.homeDir, { recursive: true });
    fs.mkdirSync(this.pasDataDir, { recursive: true });
    fs.mkdirSync(path.join(this.xdgConfigHome, "pas"), { recursive: true });
    const fakeGh = path.join(this.tmpDir, "fake-gh");
    fs.mkdirSync(fakeGh, { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, "crates/pasd/tests/fixtures/gh/gh"), path.join(fakeGh, "gh"));
    fs.chmodSync(path.join(fakeGh, "gh"), 0o755);
    fs.writeFileSync(path.join(fakeGh, "list.json"), "[]");
    fs.writeFileSync(path.join(fakeGh, "comments.json"), "[]");
    fs.writeFileSync(path.join(fakeGh, "threads.json"), JSON.stringify({data:{repository:{pullRequest:{reviewThreads:{nodes:[]}}}}}));
    this.extraPathDirs.unshift(fakeGh);

    this.signalHandler = () => {
      if (this.driverPid !== null) sendSignal(this.driverPid, "SIGKILL");
      if (this.pasdPid !== null) sendSignal(this.pasdPid, "SIGKILL");
    };
    process.once("SIGINT", this.signalHandler);
    process.once("SIGTERM", this.signalHandler);
  }

  createGitRepo(name: string): string {
    const repoPath = path.join(this.tmpDir, name);
    fs.mkdirSync(repoPath, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repoPath });
    return repoPath;
  }

  writeConfig(toml: string): string {
    const cfgPath = path.join(this.xdgConfigHome, "pas", "config.toml");
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, toml, "utf8");
    return cfgPath;
  }

  createFakeGitPush(): string {
    const binDir = path.join(this.tmpDir, "fake-git-bin");
    fs.mkdirSync(binDir, { recursive: true });
    const log = path.join(this.tmpDir, "fake-git-push.log");
    fs.writeFileSync(path.join(binDir, "git"), `#!/bin/sh\nif [ "$1" = push ]; then printf '%s\\n' "$*" >> "${log}"; exit 0; fi\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
    this.extraPathDirs.unshift(binDir);
    return log;
  }

  createFakeEditor(binName = "code"): { editorPath: string; logPath: string } {
    const binDir = path.join(this.tmpDir, "fake-bin");
    fs.mkdirSync(binDir, { recursive: true });
    const logPath = path.join(this.tmpDir, "fake-editor.log");
    const editorPath = path.join(binDir, binName);
    fs.writeFileSync(
      editorPath,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "${logPath}"\n`,
      { mode: 0o755 },
    );
    return { editorPath, logPath };
  }

  createFakeAgentAlias(binName: string): string {
    const binDir = path.join(this.tmpDir, "fake-bin");
    fs.mkdirSync(binDir, { recursive: true });
    const target = path.join(binDir, binName);
    fs.writeFileSync(target, `#!/bin/sh\nexec "${FAKE_AGENT_BIN}" "$@"\n`, {
      mode: 0o755,
    });
    if (!this.extraPathDirs.includes(binDir)) {
      this.extraPathDirs.push(binDir);
    }
    return binDir;
  }

  createFakeAcpAdapterAlias(binName: string, script?: unknown[]): string {
    const binDir = path.join(this.tmpDir, "fake-bin");
    fs.mkdirSync(binDir, { recursive: true });
    const target = path.join(binDir, binName);
    const scriptFile = path.join(this.tmpDir, `${binName}-script.json`);
    let body = "#!/bin/sh\n";
    if (script !== undefined) {
      fs.writeFileSync(scriptFile, JSON.stringify(script), "utf8");
      body += `export FAKE_ACP_SCRIPT="$(cat "${scriptFile}")"\n`;
    }
    body += `exec "${FAKE_ACP_AGENT_BIN}" "$@"\n`;
    fs.writeFileSync(target, body, { mode: 0o755 });
    if (!this.extraPathDirs.includes(binDir)) {
      this.extraPathDirs.push(binDir);
    }
    return binDir;
  }

  /**
   * Siembra 30 días de uso de agy en el HOME de prueba (una conversación con un turno
   * y una respuesta por día, en `cwd`), para que la vista Uso tenga gráfico y mapa de horas.
   */
  seedUsageData(cwd: string): void {
    const base = path.join(this.homeDir, ".gemini", "antigravity-cli");
    const convId = "e2e-uso";
    const logs = path.join(base, "brain", convId, ".system_generated", "logs");
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(base, "history.jsonl"), JSON.stringify({ conversationId: convId, workspace: cwd }) + "\n");
    const lines: string[] = [];
    const now = Date.now();
    for (let day = 0; day < 30; day++) {
      // Horas y tamaños variados para que el mapa de horas y las barras no queden uniformes.
      // La hora se fija dentro de cada día: restar horas a "ahora" juntaba días al correr de mañana.
      const ts = new Date(now - day * 86_400_000 - 120_000);
      if (day > 0) ts.setHours(21 - ((day * 5) % 14));
      lines.push(JSON.stringify({ type: "USER_INPUT", created_at: ts.toISOString() }));
      const answer = new Date(ts.getTime() + 60_000).toISOString();
      lines.push(
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          created_at: answer,
          input_tokens: 40_000 + day * 1_500,
          cache_read_tokens: 30_000,
          output_tokens: 2_000 + ((day * 7_919) % 90_000),
        }),
      );
    }
    fs.writeFileSync(path.join(logs, "transcript.jsonl"), lines.join("\n") + "\n");
  }

  private baseEnv(): NodeJS.ProcessEnv {
    const currentPath = process.env.PATH ?? "";
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: this.homeDir,
      PAS_SOCKET: this.socketPath,
      PAS_BIN: PAS_CLI_BIN,
      PAS_FAKE_GH_DIR: path.join(this.tmpDir, "fake-gh"),
      XDG_DATA_HOME: this.xdgDataHome,
      XDG_CONFIG_HOME: this.xdgConfigHome,
      PATH:
        this.extraPathDirs.length > 0
          ? `${this.extraPathDirs.join(":")}:${currentPath}`
          : currentPath,
    };
    if (!env.XDG_CACHE_HOME && process.env.HOME) {
      env.XDG_CACHE_HOME = path.join(process.env.HOME, ".cache");
    }
    if (!env.XAUTHORITY && process.env.HOME) {
      const realXauth = path.join(process.env.HOME, ".Xauthority");
      if (fs.existsSync(realXauth)) {
        env.XAUTHORITY = realXauth;
      }
    }
    if (this.pasdBinOverride) {
      env.PAS_PASD_BIN = this.pasdBinOverride;
    } else {
      delete env.PAS_PASD_BIN;
    }
    return env;
  }

  async startPasd(): Promise<number> {
    if (this.pasdPid !== null && isPidAlive(this.pasdPid)) {
      return this.pasdPid;
    }
    const proc = spawn(
      PASD_BIN,
      ["--socket", this.socketPath, "--data-dir", this.pasDataDir],
      {
        env: this.baseEnv(),
        detached: true,
        stdio: "ignore",
      },
    );
    if (!proc.pid) {
      throw new Error("No se obtuvo PID al iniciar pasd.");
    }
    proc.unref();
    this.pasdProc = proc;
    this.pasdPid = proc.pid;
    await waitForUnixSocket(this.socketPath);
    return proc.pid;
  }

  async killPasd(): Promise<void> {
    if (this.pasdPid === null) return;
    const pid = this.pasdPid;
    this.pasdPid = null;
    this.pasdProc = null;
    await terminateProcessByPid(pid);
  }

  async openApp(): Promise<Browser> {
    if (this.browser) {
      await this.closeApp();
    }
    const driverPort = await getFreePort();
    const nativePort = await getFreePort();

    const driver = spawn(
      TAURI_DRIVER_BIN,
      [
        "--port",
        String(driverPort),
        "--native-port",
        String(nativePort),
        "--native-driver",
        NATIVE_DRIVER_BIN,
      ],
      {
        env: this.baseEnv(),
        detached: true,
        stdio: "ignore",
      },
    );
    if (!driver.pid) {
      throw new Error("No se obtuvo PID al iniciar tauri-driver.");
    }
    driver.unref();
    this.driverProc = driver;
    this.driverPid = driver.pid;

    await waitForTcpPort(driverPort);

    const browser = await remote({
      hostname: "127.0.0.1",
      port: driverPort,
      path: "/",
      logLevel: "error",
      // WebdriverIO 10 made `$()` strict by default. Existing acceptance
      // selectors intentionally use comma unions for presence checks; keep
      // their assertions unchanged while preserving the pre-10 lookup mode.
      strictSelectors: false,
      connectionRetryTimeout: 30_000,
      connectionRetryCount: 3,
      capabilities: {
        "tauri:options": {
          application: PAS_GUI_BIN,
        },
      } as Record<string, unknown>,
    });

    this.browser = browser;
    await browser.$(".pas-shell").waitForExist({ timeout: 15_000 });
    await browser.$(".pas-sidebar").waitForExist({ timeout: 15_000 });
    await browser.waitUntil(
      async () => {
        const banner = await browser.$(".pas-banner").isExisting();
        const sidebar = await readTextContent(browser, ".pas-sidebar");
        // La barra plegada (recordada entre aperturas) no muestra "Sesiones · ".
        const collapsed = await browser.$(".pas-sidebar.is-collapsed").isExisting();
        return !banner && (collapsed || sidebar.includes("Sesiones · "));
      },
      { timeout: 15_000, timeoutMsg: "pas-gui no terminó de conectar al iniciar." },
    );
    return browser;
  }

  async closeApp(): Promise<void> {
    const browser = this.browser;
    this.browser = null;
    if (browser) {
      try {
        await browser.deleteSession();
      } catch {
        // Si la sesión ya cerró, seguimos con la limpieza por PID.
      }
    }
    if (this.driverPid !== null) {
      const pid = this.driverPid;
      this.driverPid = null;
      this.driverProc = null;
      await terminateProcessByPid(pid);
    }
  }

  async cleanup(): Promise<void> {
    if (this.cleanedUp) return;
    this.cleanedUp = true;

    if (this.signalHandler) {
      process.off("SIGINT", this.signalHandler);
      process.off("SIGTERM", this.signalHandler);
      this.signalHandler = null;
    }

    await this.closeApp();
    await this.killPasd();

    // Evitar referencias colgantes a los objetos ChildProcess.
    this.driverProc = null;
    this.pasdProc = null;

    fs.rmSync(this.tmpDir, { recursive: true, force: true });
  }
}

async function waitForDialogClosed(browser: Browser): Promise<void> {
  try {
    await browser.waitUntil(
      async () =>
        browser.execute(() => document.querySelector(".pas-dialog-backdrop") === null),
      { timeout: 10_000, interval: 50 },
    );
  } catch {
    const diag = await browser.execute(() => {
      const card = document.querySelector(".pas-dialog-card");
      const err = document.querySelector(".pas-field-error")?.textContent ?? "";
      const title = card?.querySelector("h4")?.textContent ?? "";
      const cwd = (document.querySelector("#ns-cwd") as HTMLInputElement | null)?.value ?? "";
      const cmd = (document.querySelector("#ns-cmd") as HTMLInputElement | null)?.value ?? "";
      return { title, err, cwd, cmd };
    });
    throw new Error(`El diálogo no se cerró a tiempo. diag=${JSON.stringify(diag)}`);
  }
}

/** Modo de agrupar de la barra lateral (desde 2026-12-08 está en el menú "Agrupar sesiones"). */
export async function getSidebarMode(browser: Browser): Promise<"state" | "project"> {
  await browser.$('.pas-sidebar button[aria-label="Agrupar sesiones"]').click();
  await browser.$("[role=menu] [role=menuitemradio]").waitForDisplayed({ timeout: 3_000 });
  const mode = (await browser.execute(() => {
    const on = Array.from(document.querySelectorAll("[role=menu] [role=menuitemradio]")).find((e) => e.getAttribute("aria-checked") === "true") as HTMLElement | undefined;
    return on?.innerText.trim().startsWith("Proyecto") ? "project" : "state";
  })) as "state" | "project";
  await browser.keys("Escape");
  await browser.pause(200);
  return mode;
}

export async function setSidebarMode(browser: Browser, mode: "state" | "project"): Promise<void> {
  await browser.$('.pas-sidebar button[aria-label="Agrupar sesiones"]').click();
  await browser.$("[role=menu] [role=menuitemradio]").waitForDisplayed({ timeout: 3_000 });
  const label = mode === "project" ? "Proyecto" : "Estado";
  for (const item of await browser.$$("[role=menu] [role=menuitemradio]")) {
    if (String(await browser.execute((e: HTMLElement) => e.innerText.trim(), item as unknown as HTMLElement)).startsWith(label)) { await item.click(); break; }
  }
  await browser.pause(400);
}

/** Selecciona una presentación de cuotas desde Ajustes, como lo haría una persona. */
export async function setQuotaStyle(browser: Browser, style: "justa"): Promise<void> {
  await browser.$('.pas-sidebar button[aria-label="Ajustes"]').click();
  await browser.$(".pas-set-nav").waitForDisplayed({ timeout: 5_000 });
  for (const item of await browser.$$(".pas-set-nav-item")) {
    if ((await item.getText()).trim() === "Apariencia") {
      await item.click();
      break;
    }
  }
  const quotaGroup = browser.$('[role="radiogroup"][aria-label="Estilo"]');
  await quotaGroup.waitForDisplayed({ timeout: 5_000 });
  const label = style === "justa" ? "La más justa" : style;
  for (const option of await quotaGroup.$$("button[role=radio]")) {
    if ((await option.getText()).trim() === label) {
      await option.click();
      return;
    }
  }
  throw new Error(`No se encontró el estilo de cuotas "${label}".`);
}

export async function addProjectViaUi(browser: Browser, repoPath: string): Promise<void> {
  const wasStateMode = !(await browser.$(".pas-add-project").isDisplayed().catch(() => false)) && (await getSidebarMode(browser)) === "state";
  if (wasStateMode) await setSidebarMode(browser, "project");
  await browser.$(".pas-add-project").click();
  const pathInput = await browser.$("#ap-path");
  await pathInput.waitForDisplayed({ timeout: 10_000 });
  await pathInput.setValue(repoPath);
  await browser.$('.pas-dialog-card button[type="submit"]').click();
  await waitForDialogClosed(browser);
  if (wasStateMode) await setSidebarMode(browser, "state");
}

export async function openFakeAgentSessionViaUi(
  browser: Browser,
  opts: { splitRightFromPane?: number; command?: string } = {},
): Promise<void> {
  const command = opts.command ?? FAKE_AGENT_BIN;
  if (opts.splitRightFromPane !== undefined) {
    const panes = await browser.$$(".pas-pane");
    const targetPane = panes[opts.splitRightFromPane];
    if (!targetPane) {
      throw new Error(`No existe el pane ${opts.splitRightFromPane} para hacer split.`);
    }
    await targetPane.$(".pas-pane-header").click({ button: "right" });
    const menuItems = await browser.$$(".pas-chat-head-menu .pas-menu-item");
    let clickedSplit = false;
    for (const item of menuItems) {
      const text = await item.getText();
      if (text.includes("Dividir a la derecha")) {
        await item.click();
        clickedSplit = true;
        break;
      }
    }
    if (!clickedSplit) {
      throw new Error("No apareció 'Dividir a la derecha' en el menú contextual del panel.");
    }
  } else {
    await browser.$(".pas-new-btn").click();
  }

  await browser.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });

  await browser.$('.pas-dialog-card button[role="combobox"][aria-label="Agente"]').click();
  const options = await browser.$$('.pas-dialog-card [role="listbox"] button[role="option"]');
  let clickedCustom = false;
  for (const option of options) {
    const label = ((await browser.execute((e: HTMLElement) => e.textContent ?? "", option)) as string).trim();
    if (label.startsWith("Comando")) {
      await option.click();
      clickedCustom = true;
      break;
    }
  }
  if (!clickedCustom) {
    const dialogText = await browser.execute(() => (document.querySelector(".pas-dialog-card") as HTMLElement | null)?.innerText ?? "");
    throw new Error(`No se encontró la opción 'Comando' en el selector de agente de Nueva sesión. opciones=${options.length} dialogo=${JSON.stringify(dialogText)}`);
  }

  const cmdInput = await browser.$("#ns-cmd");
  await cmdInput.waitForDisplayed({ timeout: 10_000 });
  await cmdInput.setValue(command);
  if ((await cmdInput.getValue()) !== command) {
    await browser.execute((val: string) => {
      const el = document.querySelector("#ns-cmd") as HTMLInputElement | null;
      if (!el) return;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(el, val);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, command);
  }

  await browser.$('.pas-dialog-card button[type="submit"]').click();
  if (opts.command) return; // el llamador maneja lo que aparezca después (p. ej. la pregunta de confianza)
  await waitForDialogClosed(browser);
}

export async function readTextContent(browser: Browser, selector: string): Promise<string> {
  return browser.execute((sel: string) => {
    return document.querySelector(sel)?.textContent ?? "";
  }, selector);
}

export async function readPaneBuffer(browser: Browser, paneIndex: number): Promise<string> {
  return browser.execute((idx: number) => {
    const hosts = document.querySelectorAll(".pas-pane .pas-terminal-host");
    const host = hosts[idx] as
      | (HTMLDivElement & { __pasReadBuffer?: () => string })
      | undefined;
    return host?.__pasReadBuffer ? host.__pasReadBuffer() : "";
  }, paneIndex);
}

export async function waitForPaneText(
  browser: Browser,
  paneIndex: number,
  expected: string,
  timeoutMs = 15_000,
): Promise<string> {
  let latest = "";
  try {
    await browser.waitUntil(
      async () => {
        latest = await readPaneBuffer(browser, paneIndex);
        return latest.includes(expected);
      },
      {
        timeout: timeoutMs,
        interval: 100,
      },
    );
  } catch {
    throw new Error(
      `El pane ${paneIndex} no mostró ${JSON.stringify(expected)} en ${timeoutMs} ms. Contenido actual:\n${latest.trim()}`,
    );
  }
  return latest;
}

export async function typeLineInPane(
  browser: Browser,
  paneIndex: number,
  line: string,
): Promise<void> {
  const panes = await browser.$$(".pas-pane");
  const pane = panes[paneIndex];
  if (!pane) {
    throw new Error(`No existe el pane ${paneIndex} para escribir.`);
  }
  await pane.$(".pas-terminal-host").click();
  await browser.waitUntil(
    async () =>
      browser.execute((idx: number) => {
        const target = document.querySelectorAll(".pas-pane")[idx];
        const active = document.activeElement;
        return Boolean(target && active && target.contains(active));
      }, paneIndex),
    { timeout: 5_000, interval: 50 },
  );
  await browser.keys([...line.split(""), "\uE007"]);
}

/** Si pas pregunta por la confianza del proyecto (primera vez con claude/codex/agy), responde explícitamente. */
export async function answerTrustIfAsked(browser: Browser, choice: "Ahora no" | "Marcar como confiable" = "Ahora no"): Promise<void> {
  const title = browser.$("#trust-title");
  try { await title.waitForDisplayed({ timeout: 2_000 }); } catch { return; }
  for (const btn of await browser.$$(".pas-dialog-card button")) {
    if ((await btn.getText()).trim() === choice) { await btn.click(); break; }
  }
  await title.waitForDisplayed({ reverse: true, timeout: 5_000 });
}
