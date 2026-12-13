import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function collectFiles(dir: string, re: RegExp): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return collectFiles(full, re);
    return re.test(entry.name) && !entry.name.includes(".test.") ? [full] : [];
  });
}

const srcRoot = path.resolve(__dirname);
const cssFiles = collectFiles(srcRoot, /\.css$/).sort();
const tsxFiles = collectFiles(srcRoot, /\.tsx$/).sort();

describe("nitidez de render (WebKitGTK 1x)", () => {
  it("no deja font-size ni shorthand font con medio píxel en CSS ni TSX", () => {
    const hits: string[] = [];
    const cssRx = /(?:font-size\s*:\s*|font\s*:[^;\n]*?\s)\d+\.5px\b/g;
    const tsxRx = /fontSize\s*:\s*["']\d+\.5px["']/g;

    for (const file of cssFiles) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        for (const match of line.matchAll(cssRx)) {
          hits.push(`${path.relative(srcRoot, file)}:${idx + 1}: ${match[0].trim()}`);
        }
      });
    }
    for (const file of tsxFiles) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        for (const match of line.matchAll(tsxRx)) {
          hits.push(`${path.relative(srcRoot, file)}:${idx + 1}: ${match[0].trim()}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });

  it("no usa bordes ni líneas de 0.5px en CSS", () => {
    const hits: string[] = [];
    const rx = /(?:^|[^0-9.])0?\.5px\b/g;
    for (const file of cssFiles) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (rx.test(line)) {
          hits.push(`${path.relative(srcRoot, file)}:${idx + 1}: ${line.trim()}`);
        }
        rx.lastIndex = 0;
      });
    }
    expect(hits).toEqual([]);
  });

  it("no usa will-change fuera de una animación", () => {
    const hits: string[] = [];
    for (const file of cssFiles) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (/\bwill-change\s*:/.test(line)) {
          hits.push(`${path.relative(srcRoot, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });

  it("no centra elementos con translate(-50% / translateX(-50% / translateY(-50%", () => {
    const hits: string[] = [];
    const rx = /translate[XY]?\([^)]*-50%/;
    for (const file of cssFiles) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (rx.test(line)) {
          hits.push(`${path.relative(srcRoot, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });

  it("no deja transform: scale(1) o translateX/Y(0) en reposo en vez de transform: none", () => {
    const hits: string[] = [];
    const rx = /transform\s*:\s*(?:scale\(1\)|translate[XY]\(0(?:px)?\)(?:\s+scale\(1\))?)\s*;/;
    for (const file of cssFiles) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (rx.test(line)) {
          hits.push(`${path.relative(srcRoot, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });

  it("no aplica backdrop-filter sobre fondos opacos", () => {
    const hits: string[] = [];
    const opaqueBgRx = /background\s*:\s*(?:var\(--(?:bg|side|surf|surf2|surf3|panel|panel-elevated)\)|#[0-9a-fA-F]{3,8})\s*;/;
    const blurRx = /(?:-webkit-)?backdrop-filter\s*:\s*([^;\n]+)/g;

    for (const file of cssFiles) {
      const content = fs.readFileSync(file, "utf8");
      for (const block of content.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
        const selector = block[1].trim();
        const body = block[2];
        const hasBlur = [...body.matchAll(blurRx)].some((m) => m[1].trim() !== "none");
        if (hasBlur && opaqueBgRx.test(body)) {
          hits.push(`${path.relative(srcRoot, file)}: ${selector}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it("usa strokeWidth entero en anillos SVG y tamaños enteros pares en íconos de anillo", () => {
    const hits: string[] = [];
    for (const file of tsxFiles) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (/strokeWidth\s*=\s*["'{]\s*\d+\.\d+/.test(line)) {
          hits.push(`${path.relative(srcRoot, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    const edgeRail = fs.readFileSync(path.join(srcRoot, "components/QuotaEdgeRail.tsx"), "utf8");
    expect(edgeRail).not.toContain("<AgentLogo agent={logoAgent} size={17}");
    expect(hits).toEqual([]);
  });
});
