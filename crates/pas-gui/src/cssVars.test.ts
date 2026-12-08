// Aceptación 2026-12-07 (bug): el aviso "Pasar esta sesión a chat" salía sin fondo porque usaba variables
// CSS que no existen (--pas-surface-raised, …). Ninguna var(--x) sin valor de respaldo puede apuntar a una
// variable que no se define en alguna hoja ni se fija desde código (setProperty o style={{"--x": …}}).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function files(dir: string, re: RegExp): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return files(p, re);
    return re.test(e.name) && !e.name.includes(".test.") ? [p] : [];
  });
}

describe("variables CSS", () => {
  it("toda var(--x) sin respaldo apunta a una variable definida", () => {
    const src = path.resolve(__dirname);
    const css = files(src, /\.css$/);
    const code = files(src, /\.tsx?$/);
    const all = (fs2: string[]) => fs2.map((f) => fs.readFileSync(f, "utf8")).join("\n");
    const defined = new Set<string>([
      ...[...all(css).matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]),
      ...[...all(code).matchAll(/setProperty\(\s*["'`](--[a-zA-Z0-9-]+)/g)].map((m) => m[1]),
      ...[...all(code).matchAll(/["'](--[a-zA-Z0-9-]+)["']\s*:/g)].map((m) => m[1]),
    ]);
    const missing: string[] = [];
    for (const f of [...css, ...code.filter((f) => f.endsWith(".tsx"))]) {
      for (const m of fs.readFileSync(f, "utf8").matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*\)/g)) {
        if (!defined.has(m[1])) missing.push(`${path.relative(src, f)}: ${m[1]}`);
      }
    }
    expect([...new Set(missing)].sort()).toEqual([]);
  });
});
