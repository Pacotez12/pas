import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AgentsSettings } from "./AgentsSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { GeneralSettings } from "./GeneralSettings";
import { GitRulesSettings } from "./GitRulesSettings";

const srcRoot = path.resolve(__dirname, "..");

function readCss(rel: string): string {
  return fs.readFileSync(path.join(srcRoot, rel), "utf8");
}

function escapeRx(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripAtBlocks(css: string): string {
  // Remove @media / @container / @starting-style blocks so top-level rule lookup is exact.
  let out = "";
  let i = 0;
  while (i < css.length) {
    if (css[i] === "@") {
      const semi = css.indexOf(";", i);
      const brace = css.indexOf("{", i);
      if (brace !== -1 && (semi === -1 || brace < semi)) {
        let depth = 0;
        let j = brace;
        for (; j < css.length; j++) {
          if (css[j] === "{") depth++;
          else if (css[j] === "}") {
            depth--;
            if (depth === 0) {
              j++;
              break;
            }
          }
        }
        i = j;
        continue;
      }
    }
    out += css[i];
    i++;
  }
  return out;
}

function lastRuleBody(css: string, selector: string): string {
  const topLevel = stripAtBlocks(css);
  const rx = new RegExp(`(?:^|\\n|\\})\\s*${escapeRx(selector)}\\s*\\{([^}]*)\\}`, "g");
  let last = "";
  for (const m of topLevel.matchAll(rx)) {
    last = m[1];
  }
  return last;
}

function allRuleBodies(css: string, selector: string): string[] {
  const topLevel = stripAtBlocks(css);
  const rx = new RegExp(`(?:^|\\n|\\})\\s*${escapeRx(selector)}\\s*\\{([^}]*)\\}`, "g");
  return [...topLevel.matchAll(rx)].map((m) => m[1]);
}

function startingStyleBody(css: string, selector: string): string {
  const rx = new RegExp(
    `@starting-style\\s*\\{\\s*${escapeRx(selector)}\\s*\\{([^}]*)\\}\\s*\\}`,
    "g",
  );
  let last = "";
  for (const m of css.matchAll(rx)) {
    last = m[1];
  }
  return last;
}

function reducedMotionContent(css: string): string {
  const blocks: string[] = [];
  for (const m of css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{/g)) {
    let depth = 1;
    let j = (m.index ?? 0) + m[0].length;
    const start = j;
    for (; j < css.length && depth > 0; j++) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") depth--;
    }
    blocks.push(css.slice(start, j - 1));
  }
  return blocks.join("\n");
}

describe("Tarea 6 · Ajustes: centrado, encabezado, tarjetas, segmentados, filas y nav", () => {
  const themeCss = readCss("theme.css");
  const sidebarCss = readCss("sidebar.css");
  const pageChromeCss = readCss("components/pageChrome.css");

  it("centra el panel de contenido (~480px) en el espacio visible descontando la columna de anillos", () => {
    const grid = lastRuleBody(themeCss, ".pas-set-grid");
    expect(grid).toMatch(/margin-inline\s*:\s*auto/);
    expect(grid).toContain("480px");

    const col = lastRuleBody(themeCss, ".pas-set-col");
    expect(col).toMatch(/max-width\s*:\s*480px/);

    const quotaEdge = lastRuleBody(themeCss, ".pas-main.has-quota-edge");
    expect(quotaEdge).toMatch(/padding-right\s*:\s*74px/);
  });

  it("usa el estilo de PageHeader en SettingsHeader y el mismo radio, borde y padding de Cuentas en .pas-set-pan", () => {
    const head = lastRuleBody(pageChromeCss, ".pas-settings-head");
    const headP = lastRuleBody(pageChromeCss, ".pas-settings-head p");
    const headH2 = lastRuleBody(pageChromeCss, ".pas-settings-head h2");
    expect(head).toContain("flex-wrap: wrap");
    expect(head).toContain("min-height: 36px");
    expect(headH2).toContain("font-size: 22px");
    expect(headH2).toContain("font-weight: 600 !important");
    expect(headH2).toContain("line-height: 26px");
    expect(headP).toContain("font-size: 13px");

    const accCard = lastRuleBody(themeCss, ".pas-acc-card");
    const setPan = lastRuleBody(themeCss, ".pas-set-pan");
    expect(accCard).toContain("border-radius: 12px");
    expect(accCard).toContain("padding: 12px 14px");
    expect(setPan).toContain("border: 1px solid var(--line)");
    expect(setPan).toContain("border-radius: 12px");
    expect(setPan).toContain("padding: 12px 14px");
  });

  it("todos los controles segmentados de Ajustes comparten clase, alto (28px), radio y estado activo", () => {
    const appHtml = renderToStaticMarkup(createElement(AppearanceSettings));
    const agentsHtml = renderToStaticMarkup(createElement(AgentsSettings));

    for (const html of [appHtml, agentsHtml]) {
      const radiogroups = [...html.matchAll(/<div[^>]*role="radiogroup"[^>]*>/g)].map((m) => m[0]);
      expect(radiogroups.length).toBeGreaterThan(0);
      for (const group of radiogroups) {
        expect(group).toContain("pas-seg-ctrl");
      }
      const radios = [...html.matchAll(/<button[^>]*role="radio"[^>]*>/g)].map((m) => m[0]);
      expect(radios.length).toBeGreaterThan(0);
      for (const radio of radios) {
        expect(radio).toContain("pas-seg-opt");
      }
    }

    const ctrl = lastRuleBody(themeCss, ".pas-seg-ctrl");
    expect(ctrl).toMatch(/min-height\s*:\s*28px/);
    expect(ctrl).toMatch(/border-radius\s*:\s*8px/);
    expect(ctrl).toContain("border: 1px solid var(--line)");

    const opt = lastRuleBody(themeCss, ".pas-seg-opt");
    expect(opt).toMatch(/height\s*:\s*(?:22|26)px/);
    expect(opt).toContain("border-radius: 6px");

    const selected = lastRuleBody(themeCss, ".pas-seg-opt.is-selected");
    expect(selected).toContain("background: var(--surf2)");
    expect(selected).toContain("color: var(--tx-strong)");
    expect(selected).toContain("font-weight: 600");
  });

  it("las filas de ajuste en General, Apariencia y Agentes usan .pas-set-row con el mismo alto mínimo y alineación", () => {
    const genHtml = renderToStaticMarkup(createElement(GeneralSettings));
    const appHtml = renderToStaticMarkup(createElement(AppearanceSettings));
    const agentsHtml = renderToStaticMarkup(createElement(AgentsSettings));

    expect(genHtml).toContain("pas-set-row");
    expect(genHtml).toContain("pas-set-row-copy");
    expect(appHtml).toContain("pas-set-row");
    expect(agentsHtml).toContain("pas-set-row");

    const row = lastRuleBody(themeCss, ".pas-set-row");
    expect(row).toContain("align-items: center");
    expect(row).toMatch(/min-height\s*:\s*\d+px/);

    const copyB = lastRuleBody(themeCss, ".pas-set-row-copy b");
    const copySpan = lastRuleBody(themeCss, ".pas-set-row-copy span");
    expect(copyB).toMatch(/font-size\s*:\s*var\(--fs-base\)/);
    expect(copyB).toMatch(/font-weight\s*:\s*var\(--fw-label\)/);
    expect(copySpan).toMatch(/font-size\s*:\s*(?:var\(--fs-sm\)|12px)/);
    expect(copySpan).toContain("color: var(--mu)");
  });

  it("la navegación lateral de Ajustes replica el estilo de fila, hover y selección de la barra lateral", () => {
    const sbItem = lastRuleBody(sidebarCss, ".pas-nav-item");
    const setItem = lastRuleBody(themeCss, ".pas-set-nav-item");

    expect(sbItem).toContain("height: 30px");
    expect(setItem).toContain("height: 30px");
    expect(setItem).toContain("min-height: 30px");
    expect(setItem).toContain("border-radius: 6px");
    expect(setItem).toContain("padding: 0 8px");
    expect(setItem).toContain("gap: 8px");

    const setActive = lastRuleBody(themeCss, ".pas-set-nav-item.is-active");
    expect(setActive).toContain("background: var(--surf3)");
    expect(setActive).toContain("color: var(--tx-strong)");
    expect(setActive).not.toContain("var(--shadow-card)");

    expect(themeCss).toMatch(/\.pas-set-nav-item[^}]*:hover[^{]*\{[^}]*color-mix\(in srgb,\s*var\(--surf\)/s);
  });

  it("las grillas de Ajustes no fuerzan columnas fijas anchas en pantallas angostas", () => {
    const narrowIdx = themeCss.indexOf("@container (max-width: 760px) {\n  .pas-set-grid");
    expect(narrowIdx).toBeGreaterThan(-1);
    const narrowBlock = themeCss.slice(narrowIdx, themeCss.indexOf("\n}\n", narrowIdx) + 2);
    expect(narrowBlock).toContain(".pas-set-agv");
    expect(narrowBlock).toContain(".pas-set-kr");
    expect(narrowBlock).toContain(".pas-set-kv-row");
  });

  it("mantiene un ancho máximo común y cómodo para todas las secciones de Ajustes", () => {
    const grid = lastRuleBody(themeCss, ".pas-set-grid");
    const col = lastRuleBody(themeCss, ".pas-set-col");
    expect(grid).toMatch(/grid-template-columns:\s*190px\s+minmax\(0,\s*480px\)/);
    expect(grid).toMatch(/max-width:\s*890px/);
    expect(col).toMatch(/max-width:\s*480px/);
  });

  it("Git reutiliza el control de input y checkbox de Ajustes", () => {
    const git = renderToStaticMarkup(createElement(GitRulesSettings));
    expect(git).toContain('class="pas-set-control"');
    expect(git).not.toContain("pas-set-control-wide");
    expect(git).toContain('class="pas-checkbox-box"');
  });

  it("los días seleccionados no usan el color de acento", () => {
    const recurringCss = readCss("components/recurring/recurring.css");
    const selected = lastRuleBody(recurringCss, ".rec-day-btn.is-on");
    expect(selected).toContain("background: var(--surf2)");
    expect(selected).toContain("color: var(--tx-strong)");
    expect(selected).not.toContain("var(--acc)");
  });

  it("las cuatro vistas vacías usan PasEmpty y sus iconos de sección", () => {
    const ext = fs.readFileSync(path.join(srcRoot, "components/ExtView.tsx"), "utf8");
    const usage = fs.readFileSync(path.join(srcRoot, "components/usage/UsageView.tsx"), "utf8");
    const recurring = fs.readFileSync(path.join(srcRoot, "components/recurring/RecurringView.tsx"), "utf8");
    expect(ext).toContain("<Code />");
    expect(ext).toContain("<Code />");
    expect(usage).toContain("<PasEmpty icon={<ChartBar />}");
    expect(recurring).toContain("<PasEmpty icon={<Repeat />}");
    expect(ext).toContain("<PasEmpty icon={<Code />}");
    expect(ext).not.toContain("<WarningCircle />");
  });

  it("la barra de notas no se renderiza cuando no hay notas", () => {
    const source = fs.readFileSync(path.join(srcRoot, "components/SendNotesMenu.tsx"), "utf8");
    expect(source).toMatch(/totalCount\s*===\s*0[\s\S]{0,40}return null/);
  });
});

describe("Tarea 7 · Movimiento: flotantes con --ease-pas, reduced-motion sin scale y cero animación en alta frecuencia", () => {
  const themeCss = readCss("theme.css");
  const sidebarCss = readCss("sidebar.css");
  const chatCss = readCss("chat.css");
  const chipsCss = readCss("components/composerChips.css");
  const overviewCss = readCss("overview.css");
  const prCss = readCss("components/pr.css");

  const floatingSpecs: Array<{
    name: string;
    css: string;
    selector: string;
    originPattern: RegExp;
  }> = [
    { name: ".pas-menu", css: themeCss, selector: ".pas-menu", originPattern: /transform-origin\s*:\s*top left/ },
    { name: ".pas-dialog-card", css: themeCss, selector: ".pas-dialog-card", originPattern: /transform-origin\s*:\s*center/ },
    { name: ".pas-qedge-pop", css: themeCss, selector: ".pas-qedge-pop", originPattern: /transform-origin\s*:\s*right/ },
    { name: ".pas-select-menu", css: themeCss, selector: ".pas-select-menu", originPattern: /transform-origin\s*:\s*top/ },
    { name: ".pas-confirm-popover", css: themeCss, selector: ".pas-confirm-popover", originPattern: /transform-origin\s*:\s*top right/ },
    { name: ".pas-ports-pop", css: themeCss, selector: ".pas-ports-pop", originPattern: /transform-origin\s*:\s*top left/ },
    { name: ".pas-git-account-details", css: themeCss, selector: ".pas-git-account-details", originPattern: /transform-origin\s*:\s*top right/ },
    { name: ".pas-acc-picker", css: themeCss, selector: ".pas-acc-picker", originPattern: /transform-origin\s*:\s*top left/ },
    { name: ".pas-session-close-dialog", css: themeCss, selector: ".pas-session-close-dialog", originPattern: /transform-origin\s*:\s*center/ },
    { name: ".pas-quota-pop", css: sidebarCss, selector: ".pas-quota-pop", originPattern: /transform-origin\s*:\s*bottom left/ },
    { name: ".pas-sidebar-grouping-menu", css: sidebarCss, selector: ".pas-sidebar-grouping-menu", originPattern: /transform-origin\s*:\s*top right/ },
    { name: ".pas-rail-flyout", css: sidebarCss, selector: ".pas-rail-flyout", originPattern: /transform-origin\s*:\s*left/ },
    { name: ".pas-menu.pas-chat-head-more-menu", css: chatCss, selector: ".pas-menu.pas-chat-head-more-menu", originPattern: /transform-origin\s*:\s*top right/ },
    { name: ".pas-pane-details", css: chatCss, selector: ".pas-pane-details", originPattern: /transform-origin\s*:\s*top left/ },
    { name: ".pas-chat-send-wrap .pas-send-menu", css: chatCss, selector: ".pas-chat-send-wrap .pas-send-menu", originPattern: /transform-origin\s*:\s*bottom right/ },
    { name: ".pas-send-menu", css: chatCss, selector: ".pas-send-menu", originPattern: /transform-origin\s*:\s*bottom right/ },
    { name: ".pas-session-account-pop", css: chatCss, selector: ".pas-session-account-pop", originPattern: /transform-origin\s*:\s*top right/ },
    { name: ".pas-composer-menu", css: chipsCss, selector: ".pas-composer-menu", originPattern: /transform-origin\s*:\s*bottom left/ },
    { name: ".pas-pr-dialog", css: prCss, selector: ".pas-pr-dialog", originPattern: /transform-origin\s*:\s*center/ },
    { name: ".pas-pr-panel", css: prCss, selector: ".pas-pr-panel", originPattern: /transform-origin\s*:\s*top left/ },
  ];

  it("todos los menús, popovers, desplegables y diálogos declaran entrada opacity + scale(0.97→1) en 140–180ms con --ease-pas, origen hacia el disparador y transform: none en reposo", () => {
    for (const spec of floatingSpecs) {
      const body = lastRuleBody(spec.css, spec.selector);
      expect(body, `${spec.name} origen`).toMatch(spec.originPattern);
      expect(body, `${spec.name} estado final transform: none`).toMatch(/transform\s*:\s*none/);
      expect(body, `${spec.name} easing --ease-pas`).toContain("var(--ease-pas)");
      const msMatch = body.match(/(\d+)ms/);
      expect(msMatch, `${spec.name} duración en ms`).not.toBeNull();
      const ms = Number(msMatch![1]);
      expect(ms, `${spec.name} duración ${ms}ms`).toBeGreaterThanOrEqual(140);
      expect(ms, `${spec.name} duración ${ms}ms`).toBeLessThanOrEqual(180);

      const start = startingStyleBody(spec.css, spec.selector);
      expect(start, `${spec.name} @starting-style`).toContain("opacity: 0");
      expect(start, `${spec.name} @starting-style scale(0.97)`).toContain("scale(0.97)");
    }

    expect(lastRuleBody(overviewCss, ".pas-ov-win-menu")).toContain("transform-origin: top right");
    expect(lastRuleBody(overviewCss, ".pas-mini-menu")).toContain("transform-origin: top right");
  });

  it("prefers-reduced-motion solo hace fundido de opacidad sin scale", () => {
    expect(themeCss).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*transition-property:\s*opacity\s*!important[\s\S]*transform:\s*none\s*!important/);
    expect(themeCss).toMatch(/html\.pas-reduced-motion[\s\S]*transition-property:\s*opacity\s*!important[\s\S]*transform:\s*none\s*!important/);

    for (const [label, css] of [
      ["chat.css", chatCss],
      ["composerChips.css", chipsCss],
      ["sidebar.css", sidebarCss],
      ["pr.css", prCss],
    ] as const) {
      const reduced = reducedMotionContent(css);
      expect(reduced.length, `${label} tiene bloque reduced-motion`).toBeGreaterThan(0);
      expect(reduced, `${label} reduced-motion hace fundido de opacidad`).toContain("opacity");
      expect(reduced, `${label} reduced-motion quita transform`).toContain("transform: none");
      expect(reduced, `${label} reduced-motion no apaga la opacidad en flotantes con transition: none`).not.toMatch(/\.pas-(?:composer-menu|chat-head-more-menu|pane-details|send-menu|sidebar-grouping-menu|quota-pop|pr-dialog|pr-panel)[^}]*transition\s*:\s*none/);
    }
  });

  it("nada de animación en paleta Ctrl K, cambio de sesión, foco, escritura ni filas de la barra lateral", () => {
    for (const sel of [".pas-pal-backdrop", ".pas-pal", ".pas-pal-it"]) {
      const body = lastRuleBody(themeCss, sel);
      expect(body, `${sel} sin transition`).not.toMatch(/\btransition\s*:/);
      expect(body, `${sel} sin animation`).not.toMatch(/\banimation\s*:/);
      expect(startingStyleBody(themeCss, sel), `${sel} sin @starting-style`).toBe("");
    }

    for (const body of allRuleBodies(themeCss, ".pas-dock-host")) {
      expect(body).not.toMatch(/\btransition\s*:/);
    }
    // Panel nuevo al dividir: solo fundido de opacidad (spec aceptacion-movimiento-piezas §5). Nada más se anima.
    for (const body of allRuleBodies(themeCss, ".pas-pane")) {
      const t = body.match(/\btransition\s*:\s*([^;]+)/)?.[1];
      if (t) expect(t.trim()).toMatch(/^opacity\s/);
    }
    for (const body of allRuleBodies(themeCss, ".pas-tab")) {
      expect(body).not.toMatch(/\btransition\s*:/);
    }
    for (const body of allRuleBodies(themeCss, ".pas-chat-ta")) {
      expect(body).not.toMatch(/\btransition\s*:/);
    }
    for (const body of allRuleBodies(themeCss, ".pas-input,\n.pas-select-trigger")) {
      expect(body).not.toMatch(/\btransition\s*:/);
    }

    for (const body of allRuleBodies(sidebarCss, ".pas-ses")) {
      expect(body).not.toMatch(/\btransition\s*:/);
    }
    for (const body of allRuleBodies(themeCss, ".pas-ses")) {
      expect(body).not.toMatch(/\btransition\s*:/);
    }
    expect(lastRuleBody(sidebarCss, ".pas-ses.is-flip-new")).toBe("");
    expect(sidebarCss).not.toContain("pas-sidebar-row-in");
    for (const body of allRuleBodies(themeCss, ".pas-rep")) {
      expect(body).not.toMatch(/\btransition\s*:/);
    }
  });
});
