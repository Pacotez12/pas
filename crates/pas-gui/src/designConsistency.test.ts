import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const cssRoot = join(process.cwd(), "src");
function findCssFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? findCssFiles(path) : entry.name.endsWith(".css") ? [path] : [];
  });
}

const cssFiles = findCssFiles(cssRoot);

const allowedRadii = new Set(["0", "6px", "8px", "12px", "999px"]);
const floatingSelector = /menu|popover|dialog|toast|palette|dropdown|tooltip|account-details|sheet|send-bar|find-bar|flyout|account-pop|banner|dock-tab-ghost|\bpal\b|\.pas-md\s+pre|icon-dock|icon-ttl/i;
const literalColor = /(?:#[0-9a-f]{3,8}\b|(?:rgb|rgba|hsl|hsla)\([^)]*\)|\b(?:red|blue|green|black|white)\b)/i;

function blocks(source: string) {
  return [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1].trim(),
    body: match[2],
  }));
}

describe("consistencia visual del CSS", () => {
  test("usa solo radios de la escala aprobada", () => {
    const violations: string[] = [];
    for (const file of cssFiles) {
      for (const block of blocks(readFileSync(file, "utf8"))) {
        for (const declaration of block.body.matchAll(/border-radius\s*:\s*([^;]+);?/g)) {
          const values = declaration[1].trim().split(/\s+/);
          if (values.some((value) => !allowedRadii.has(value) && value !== "inherit" && !value.startsWith("var(--radius-"))) {
            violations.push(`${file}: ${block.selector} -> ${declaration[1].trim()}`);
          }
        }
      }
    }
    expect(violations, violations.join("\n")).toEqual([]);
  });

  test("usa tokens para bordes de color fuera de los temas", () => {
    const violations: string[] = [];
    for (const file of cssFiles) {
      for (const block of blocks(readFileSync(file, "utf8"))) {
        if (block.selector.startsWith(":root")) continue;
        for (const declaration of block.body.matchAll(/border(?:-(?:top|right|bottom|left))?\s*:\s*[^;]+/g)) {
          if (literalColor.test(declaration[0])) violations.push(`${file}: ${block.selector} -> ${declaration[0].trim()}`);
        }
      }
    }
    expect(violations, violations.join("\n")).toEqual([]);
  });

  test("reserva sombras para elementos flotantes", () => {
    const violations: string[] = [];
    for (const file of cssFiles) {
      for (const block of blocks(readFileSync(file, "utf8"))) {
        for (const declaration of block.body.matchAll(/box-shadow\s*:\s*([^;]+);?/g)) {
          const value = declaration[1].trim();
          const isNonElevating = value.replace(/\s*!important$/, "") === "none" || value.includes("inset") || /focus|active|selected|drop-target|dot|spin|cnt|swatch|undo-dlg|has-err|::after|::before|is-primary|^\d+%$/i.test(block.selector);
          if (!isNonElevating && !floatingSelector.test(block.selector)) {
            violations.push(`${file}: ${block.selector} -> ${value}`);
          }
        }
      }
    }
    expect(violations, violations.join("\n")).toEqual([]);
  });
});
