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

**pas** (Parallel Agent Sessions) es un multiplexor para trabajar con varios agentes de código a la vez. Cada sesión vive en el daemon `pasd`, así que podés cerrar la ventana y volver sin perder los procesos en curso.

## Qué hace

- **Sesiones en terminal o chat:** abrí sesiones de Claude Code, Codex y agy en modo terminal (PTY) o chat (vía ACP), organizadas en pestañas y splits.
- **Varias cuentas por agente:** reutilizá tus directorios de configuración (`~/.claude`, `~/.codex` y perfiles adicionales) sin leer credenciales ni rotar cuentas automáticamente.
- **Worktrees e historial separado:** creá un worktree nuevo o abrí uno desde una rama local o remota, con confirmación antes de perder cambios al mergear o borrar. Cada worktree mantiene su propio historial de comandos en `zsh`, `bash` y `fish` (se puede apagar en **Ajustes > Terminal**).
- **Asociar carpetas a GitHub:** vinculá un proyecto local a un repositorio de GitHub; si la carpeta está vacía lo clona, y si ya tiene código inicializa git si hace falta y conecta el remoto `origin` sin borrar archivos.
- **Avisos cuando te necesitan:** estado en vivo por sesión y notificaciones de escritorio con acceso directo cuando un agente espera tu respuesta.
- **Anillos de cuota flotantes:** barra flotante en el borde de la ventana con el uso por cuenta; se puede mover verticalmente arrastrando, plegar en una pestaña y mostrar aviso al superar el umbral configurado.
- **Uso por período y proyecto:** vista de consumo de tokens de entrada/salida, caché y turnos en períodos **Hoy**, **7d** y **30d**, desglosado por día, proyecto, carpeta, agente y cuenta.
- **Ajustes de agentes y apariencia:** en **Ajustes > Agentes** consultás las versiones instaladas de Claude, Codex y agy, los actualizás desde la app sin cortar sesiones abiertas y elegís si cada uno se abre en **Chat** o **Terminal**. En **Ajustes > Apariencia** podés elegir el tema de la terminal (**Como la app**, **Clara** u **Oscura**) de forma independiente al tema general.
- **Tareas recurrentes:** programá prompts periódicos eligiendo proyecto o worktree, agente, cuenta, modo y frecuencia con agenda semanal.
- **Skills y MCP:** revisá qué skills y servidores MCP tiene cada agente y compartilos entre Claude, Codex y agy sin exponer secretos.
- **Seguir conversaciones externas:** detectá conversaciones empezadas fuera de `pas` y retomalas dentro de una sesión con su proyecto y cuenta.

## SSH y `pas` en el servidor

- **Hosts y herramientas remotas:** importá hosts desde `~/.ssh/config` o cargalos manualmente, abrí terminales SSH, configurá túneles de puertos, subí archivos y abrí carpetas remotas en VS Code.
- **Despliegue sin `sudo` ni internet:** `pas` puede subir e instalar binarios estáticos de `pasd` y `pas` (`x86_64-unknown-linux-musl`) en `~/.local/share/pas-remote/<versión>` dentro del servidor, sin requerir permisos de administrador ni acceso a internet en el host remoto.
- **Sesiones, agentes y cuotas del servidor:** una vez conectado el `pasd` remoto por túnel de socket UNIX, la barra lateral agrupa proyectos y sesiones remotas bajo su host, detecta los agentes disponibles en el servidor y muestra sus cuotas.
- **Reconexión:** ante caídas de red intenta reconectar automáticamente (con esperas progresivas hasta 10 intentos, salvo fallos de autenticación) y retoma el estado del host.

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

Para generar paquetes instalables (rpm y deb) con `pas-gui`, `pasd`, `pas` y los binarios para servidores que se suben por SSH, usá la configuración de empaquetado. Requiere `rustup target add x86_64-unknown-linux-musl` y, para el rpm, `rpm-build`:

```sh
cd crates/pas-gui
cargo tauri build --config src-tauri/tauri.bundle.conf.json --bundles rpm,deb
```

Para el modo chat, Claude y Codex usan sus adaptadores ACP (`@agentclientprotocol/claude-agent-acp` y `@agentclientprotocol/codex-acp`), que la app ofrece instalar de forma local en `~/.local/share/pas/acp`. `agy` ya incluye su propio adaptador.

## Desarrollo y tests

Para levantar la app en desarrollo:

```sh
cd crates/pas-gui && npm run dev       # servidor frontend en localhost:1420
cd crates/pas-gui && cargo tauri dev   # app de escritorio en desarrollo
```

Suites de tests:

```sh
cargo test --workspace                 # tests de Rust (agentes y HOME aislados)
cd crates/pas-gui && npm test          # tests unitarios del frontend (vitest)
cd crates/pas-gui && npm run e2e       # tests E2E de la GUI (tauri-driver + WebKitWebDriver)
```

> **Advertencia sobre los tests E2E:** no corras pruebas E2E ni binarios de prueba apuntando a tus datos reales (`HOME`, `~/.local/share/pas/`, `~/.config/pas/` o el socket del daemon activo). La suite `npm run e2e` crea su propio directorio temporal aislado con `HOME`, `XDG_DATA_HOME`, `XDG_CONFIG_HOME` y `PAS_SOCKET` propios para evitar modificar sesiones, cuentas, historiales o proyectos reales.

Scripts para despliegue remoto y pruebas SSH:

- `scripts/build-remote.sh`: compila los binarios estáticos de `pasd` y `pas` para `x86_64-unknown-linux-musl` y los deja en `target/remote/` (requiere `rustup target add x86_64-unknown-linux-musl`).
- `scripts/ssh-testbed.sh`: levanta o elimina un contenedor `openssh-server` local con `podman` (`up` / `down`) para correr el test de integración SSH bajo demanda:

```sh
./scripts/build-remote.sh
cargo test -p pasd --test ssh_remote_integration -- --ignored
```

## Configuración

`~/.config/pas/config.toml` (o `$XDG_CONFIG_HOME/pas/config.toml`; todo es opcional):

```toml
notifications = true
quota_warn_percent = 80
editor = "code"
worktrees_dir = "~/.local/share/pas/worktrees"
scheduled_morning = "08:30"
separate_worktree_history = true
```

Los datos viven en `~/.local/share/pas/` (base SQLite `pas.db`, cuentas, worktrees, historiales por worktree y adaptadores ACP).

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
