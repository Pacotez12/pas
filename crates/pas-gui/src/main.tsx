import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import "@fontsource-variable/inter";
import "@fontsource/hedvig-letters-serif/400.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "@xterm/xterm/css/xterm.css";
import "./theme.css";
import "./typography.css";
import "./setup.css";
import { App } from "./App";
import { MiniList } from "./components/MiniList";
import { TodosWindow } from "./components/TodosWindow";
import { installReducedMotion } from "./state/motion";

installReducedMotion();

function currentWindowLabel(): string {
  try {
    return getCurrentWebviewWindow().label;
  } catch {
    return "main";
  }
}

const label = currentWindowLabel();
const rootView =
  label === "todos" ? (
    <TodosWindow />
  ) : label === "mini" ? (
    <MiniList />
  ) : (
    <App />
  );

createRoot(document.getElementById("root")!).render(
  <StrictMode>{rootView}</StrictMode>,
);
