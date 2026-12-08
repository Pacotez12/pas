import type { AppIconVariant } from "../api/pas";
import doradoImg from "../../src-tauri/icons/variants/dorado.png";
import medianocheImg from "../../src-tauri/icons/variants/medianoche.png";
import azulImg from "../../src-tauri/icons/variants/azul.png";
import papelImg from "../../src-tauri/icons/variants/papel.png";
import oroImg from "../../src-tauri/icons/variants/oro.png";

export type BuiltinAppIconVariant = Exclude<AppIconVariant, "custom">;

export interface AppIconVariantMeta {
  id: BuiltinAppIconVariant;
  nameKey: BuiltinAppIconVariant;
  descKey: BuiltinAppIconVariant;
}

export const APP_ICON_VARIANTS: readonly AppIconVariantMeta[] = [
  { id: "dorado", nameKey: "dorado", descKey: "dorado" },
  { id: "medianoche", nameKey: "medianoche", descKey: "medianoche" },
  { id: "azul", nameKey: "azul", descKey: "azul" },
  { id: "papel", nameKey: "papel", descKey: "papel" },
  { id: "oro", nameKey: "oro", descKey: "oro" },
] as const;

export const APP_ICON_IMAGES: Record<BuiltinAppIconVariant, string> = {
  dorado: doradoImg,
  medianoche: medianocheImg,
  azul: azulImg,
  papel: papelImg,
  oro: oroImg,
};

export function nextIcon(id: AppIconVariant, dir: 1 | -1): AppIconVariant {
  const idx = APP_ICON_VARIANTS.findIndex((variant) => variant.id === id);
  if (idx === -1) {
    return dir === 1 ? "dorado" : "oro";
  }
  const len = APP_ICON_VARIANTS.length;
  return APP_ICON_VARIANTS[(idx + dir + len) % len].id;
}

function extractErrorMessage(err: unknown): string {
  if (typeof err === "string") {
    const clean = err.replace(/^Error:\s*/, "").trim();
    return clean || "No se pudo cambiar el ícono. Probá de nuevo.";
  }
  if (err instanceof Error) {
    const clean = err.message.trim();
    return clean || "No se pudo cambiar el ícono. Probá de nuevo.";
  }
  if (err && typeof err === "object" && "message" in err && typeof err.message === "string") {
    const clean = err.message.trim();
    return clean || "No se pudo cambiar el ícono. Probá de nuevo.";
  }
  const clean = String(err).replace(/^Error:\s*/, "").trim();
  return clean || "No se pudo cambiar el ícono. Probá de nuevo.";
}

export async function chooseIcon(
  current: AppIconVariant,
  next: AppIconVariant,
  set: (variant: AppIconVariant, customPath?: string) => Promise<void>,
  customPath?: string,
): Promise<{ selected: AppIconVariant; error: string | null }> {
  try {
    await set(next, customPath);
    return { selected: next, error: null };
  } catch (err) {
    return { selected: current, error: extractErrorMessage(err) };
  }
}
