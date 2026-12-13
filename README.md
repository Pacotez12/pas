<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/pas-logo-dark.png">
    <img alt="pas" src="docs/brand/pas-logo-light.png" width="360">
  </picture>
</p>

<p align="center">
  <b>Parallel Agent Sessions</b><br>
  Tus agentes, en un solo lugar.
</p>

<p align="center">
  <img alt="Linux" src="https://img.shields.io/badge/plataforma-Linux-0b1636">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-2024-e7b04a">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-2f6bff">
</p>

---

`pas` es un multiplexor para trabajar con varios agentes de código a la vez. Cada sesión vive en el daemon `pasd`, así que podés cerrar la ventana y volver sin perder los procesos en curso.

## Qué hace

- **Sesiones en terminal o chat:** abrí sesiones de Claude Code, Codex y agy en modo terminal (PTY) o chat (vía ACP), organizadas en pestañas y splits.
- **Varias cuentas por agente:** reutilizá tus directorios de configuración (`~/.claude`, `~/.codex` y perfiles adicionales) sin leer credenciales ni rotar cuentas automáticamente.
- **Worktrees:** creá un worktree nuevo o abrí uno desde una rama local o remota, con confirmación antes de perder cambios al mergear o borrar.
- **Avisos cuando te necesitan:** estado en vivo por sesión y notificaciones de escritorio con acceso directo cuando un agente espera tu respuesta.
- **Anillos de cuota por cuenta:** barra flotante y plegable en el borde de la ventana con el uso por cuenta y aviso al superar el umbral configurado.
- **Uso por proyecto y carpeta:** vista de consumo de tokens de entrada/salida y turnos por período, proyecto, carpeta, agente y cuenta.
- **Tareas recurrentes:** programá prompts periódicos eligiendo proyecto o worktree, agente, cuenta, modo y frecuencia con agenda semanal.
- **Skills y MCP:** revisá qué skills y servidores MCP tiene cada agente y compartilos entre Claude, Codex y agy sin exponer secretos.
- **Seguir conversaciones externas:** detectá conversaciones empezadas fuera de `pas` y retomalas dentro de una sesión con su proyecto y cuenta.
- **SSH:** conectate a hosts de `~/.ssh/config` o manuales con terminal remota, túneles de puertos y subida de archivos.

## Orquestar desde la terminal

```sh
pas new --title worker -- agy
pas new --worktree --branch pas/csv -- claude
pas send worker "Agregá exportación CSV y corré los tests"
pas wait worker --until idle --timeout 600
pas read worker --lines 40
pas list
pas kill worker
```

`pas` arranca `pasd` automáticamente si no está corriendo y se comunica por JSON-RPC sobre `$XDG_RUNTIME_DIR/pas/pasd.sock`.

## Instalar

Por ahora `pas` funciona solo en Linux; macOS y Windows todavía no están soportados. No hay instaladores publicados, así que se instala compilando desde el código.

Requisitos:

- Linux
- Rust estable (edición 2024)
- Node.js 20+
- [Dependencias de sistema para Tauri 2](https://v2.tauri.app/start/prerequisites/)
- `tauri-cli` (`cargo install tauri-cli`)

## Compilar desde el código

```sh
git clone https://github.com/Pacotez12/pas
cd pas
cargo build --release -p pasd -p pas-cli
cd crates/pas-gui
npm install
cargo tauri build --no-bundle
```

Los binarios quedan en `target/release/` (`pasd`, `pas` y `pas-gui`). Copialos a una carpeta de tu `PATH` (por ejemplo `~/.local/bin/`) para que `pas` y `pas-gui` encuentren `pasd`.

Para el modo chat, Claude y Codex usan sus adaptadores ACP (`@agentclientprotocol/claude-agent-acp` y `@agentclientprotocol/codex-acp`), que la app ofrece instalar de forma local en `~/.local/share/pas/acp`. `agy` ya incluye su propio adaptador.

Comandos de desarrollo y tests:

```sh
cargo test --workspace                 # tests de Rust (agentes y HOME aislados)
cd crates/pas-gui && npm run dev       # servidor frontend en localhost:1420
cd crates/pas-gui && cargo tauri dev   # app de escritorio en desarrollo
cd crates/pas-gui && npm test          # tests unitarios del frontend (vitest run)
```

## Configuración

`~/.config/pas/config.toml` (o `$XDG_CONFIG_HOME/pas/config.toml`; todo es opcional):

```toml
notifications = true
quota_warn_percent = 80
editor = "code"
worktrees_dir = "~/.local/share/pas/worktrees"
scheduled_morning = "08:30"
```

Los datos viven en `~/.local/share/pas/` (base SQLite `pas.db`, cuentas, worktrees y adaptadores ACP).

## Cómo está hecho

| Crate | Qué hace |
|---|---|
| `pas-core` | Protocolo JSON-RPC, cliente y autoarranque del daemon |
| `pasd` | Daemon: sesiones PTY, chat ACP, cuentas, cuotas, worktrees, uso, recurrentes, skills/MCP y SSH |
| `pas-cli` | CLI `pas` |
| `pas-gui` | App de escritorio en Tauri 2, React y xterm.js |
| `tools/fake-agent`, `tools/fake-acp-agent` | Agentes simulados para tests |

## Estado

En desarrollo activo para uso personal. Por ahora solo funciona en Linux (macOS y Windows todavía no) y la interfaz está en español.

## Licencia

El código se publica bajo [MIT](LICENSE-MIT) o [Apache-2.0](LICENSE-APACHE), a tu elección.

El logo, el personaje y los íconos no entran en esa licencia: ver [LICENSE-ASSETS](LICENSE-ASSETS).
