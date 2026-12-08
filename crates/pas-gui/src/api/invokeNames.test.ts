// Toda llamada invoke("x") de la GUI tiene que tener un comando Tauri registrado con ese nombre;
// si no, la pantalla queda vacía sin error visible (pasó con ext.* y chat.search).
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const root = path.resolve(__dirname, "..", "..");
function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}

it("cada invoke de la GUI apunta a un comando Tauri registrado", () => {
  const lib = fs.readFileSync(path.join(root, "src-tauri/src/lib.rs"), "utf8");
  const registered = new Set([...lib.matchAll(/(?:commands|windows)::([a-z0-9_]+)/g)].map((m) => m[1]));
  const invoked = new Set<string>();
  for (const file of walk(path.join(root, "src"))) {
    for (const m of fs.readFileSync(file, "utf8").matchAll(/invoke(?:<[^>]*>)?\("([^"]+)"/g)) invoked.add(m[1]);
  }
  expect([...invoked].filter((name) => !registered.has(name))).toEqual([]);
});
