export interface KeyBinding {
  code: string;
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
}

export interface KeyActionDef {
  id: string;
  label: string;
  description?: string;
  defaultBinding: KeyBinding | null;
}

export const DEFAULT_ACTIONS: KeyActionDef[] = [
  {
    id: "new-session",
    label: "Nueva sesión",
    defaultBinding: {
      code: "KeyT",
      key: "T",
      ctrl: true,
      shift: true,
      alt: false,
      meta: false,
    },
  },
  {
    id: "overview",
    label: "Ir a Todos",
    defaultBinding: {
      code: "KeyA",
      key: "A",
      ctrl: true,
      shift: true,
      alt: false,
      meta: false,
    },
  },
  {
    id: "palette",
    label: "Buscar",
    description: "sesiones, archivos y conversaciones",
    defaultBinding: {
      code: "KeyK",
      key: "K",
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
    },
  },
  {
    id: "quick-terminal",
    label: "Terminal rápida",
    defaultBinding: {
      code: "Backquote",
      key: "`",
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
    },
  },
  {
    id: "chat-search",
    label: "Buscar en el chat",
    defaultBinding: {
      code: "KeyF",
      key: "F",
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
    },
  },
  {
    id: "next-waiting",
    label: "Sesión siguiente que necesita algo",
    defaultBinding: {
      code: "KeyJ",
      key: "J",
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
    },
  },
  {
    id: "split-right",
    label: "Dividir a la derecha",
    defaultBinding: {
      code: "KeyD",
      key: "D",
      ctrl: true,
      shift: true,
      alt: false,
      meta: false,
    },
  },
  {
    id: "split-down",
    label: "Dividir abajo",
    defaultBinding: {
      code: "KeyE",
      key: "E",
      ctrl: true,
      shift: true,
      alt: false,
      meta: false,
    },
  },
  {
    id: "close-pane",
    label: "Cerrar sesión",
    defaultBinding: {
      code: "KeyW",
      key: "W",
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
    },
  },
  {
    id: "toggle-sidebar",
    label: "Alternar barra lateral",
    defaultBinding: {
      code: "KeyB",
      key: "B",
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
    },
  },
];

const RESERVED_CTRL_CODES = new Map<string, string>([
  ["KeyC", "Ctrl+C"],
  ["KeyD", "Ctrl+D"],
  ["KeyZ", "Ctrl+Z"],
  ["KeyL", "Ctrl+L"],
  ["KeyR", "Ctrl+R"],
]);

export function defaultBindingsMap(): Record<string, KeyBinding | null> {
  const out: Record<string, KeyBinding | null> = {};
  for (const act of DEFAULT_ACTIONS) {
    out[act.id] = act.defaultBinding ? { ...act.defaultBinding } : null;
  }
  return out;
}

export function formatBindingParts(binding: KeyBinding | null | undefined): string[] {
  if (!binding) return [];
  const parts: string[] = [];
  if (binding.ctrl) parts.push("Ctrl");
  if (binding.alt) parts.push("Alt");
  if (binding.shift) parts.push("Shift");
  if (binding.meta) parts.push("Super");
  const keyLabel = binding.key.length === 1 ? binding.key.toUpperCase() : binding.key;
  parts.push(keyLabel);
  return parts;
}

export function formatBindingText(binding: KeyBinding | null | undefined): string {
  return formatBindingParts(binding).join("+");
}

export function bindingsEqual(
  a: KeyBinding | null | undefined,
  b: KeyBinding | null | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.code === b.code &&
    a.ctrl === b.ctrl &&
    a.shift === b.shift &&
    a.alt === b.alt &&
    a.meta === b.meta
  );
}

export function matchesBinding(
  ev: {
    code: string;
    key: string;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
  },
  binding: KeyBinding | null | undefined,
): boolean {
  if (!binding) return false;
  const keyMatches = ev.code
    ? ev.code === binding.code
    : ev.key.toUpperCase() === binding.key.toUpperCase();
  return (
    keyMatches &&
    ev.ctrlKey === binding.ctrl &&
    ev.shiftKey === binding.shift &&
    ev.altKey === binding.alt &&
    ev.metaKey === binding.meta
  );
}

export function bindingFromKeyboardEvent(ev: {
  code: string;
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}): KeyBinding | null {
  if (
    ev.key === "Control" ||
    ev.key === "Shift" ||
    ev.key === "Alt" ||
    ev.key === "Meta"
  ) {
    return null;
  }
  if (!ev.ctrlKey && !ev.altKey && !ev.metaKey) {
    return null;
  }
  return {
    code: ev.code,
    key: ev.key.length === 1 ? ev.key.toUpperCase() : ev.key,
    ctrl: ev.ctrlKey,
    shift: ev.shiftKey,
    alt: ev.altKey,
    meta: ev.metaKey,
  };
}

export function isReservedBinding(binding: KeyBinding): string | null {
  if (binding.ctrl && !binding.shift && !binding.alt && !binding.meta) {
    const label = RESERVED_CTRL_CODES.get(binding.code);
    if (label) {
      return `${label} lo usa la terminal para cortar procesos; elegí otra.`;
    }
  }
  return null;
}

export function findConflict(
  bindings: Record<string, KeyBinding | null>,
  actionId: string,
  candidate: KeyBinding,
): KeyActionDef | null {
  for (const act of DEFAULT_ACTIONS) {
    if (act.id === actionId) continue;
    if (bindingsEqual(bindings[act.id], candidate)) {
      return act;
    }
  }
  return null;
}

export function applyBinding(
  bindings: Record<string, KeyBinding | null>,
  actionId: string,
  candidate: KeyBinding | null,
  unbindConflict = true,
): Record<string, KeyBinding | null> {
  const next: Record<string, KeyBinding | null> = { ...bindings };
  if (candidate && unbindConflict) {
    for (const act of DEFAULT_ACTIONS) {
      if (act.id !== actionId && bindingsEqual(next[act.id], candidate)) {
        next[act.id] = null;
      }
    }
  }
  next[actionId] = candidate;
  return next;
}

export function resetBinding(
  bindings: Record<string, KeyBinding | null>,
  actionId: string,
): Record<string, KeyBinding | null> {
  const def = DEFAULT_ACTIONS.find((a) => a.id === actionId);
  return {
    ...bindings,
    [actionId]: def?.defaultBinding ? { ...def.defaultBinding } : null,
  };
}

export function loadKeybindings(rawJson: string | null): {
  bindings: Record<string, KeyBinding | null>;
  warning: string | null;
} {
  const defaults = defaultBindingsMap();
  if (!rawJson || !rawJson.trim()) {
    return { bindings: defaults, warning: null };
  }
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        bindings: defaults,
        warning:
          "keybindings.json tiene un error en la línea 1; uso los atajos de fábrica hasta que lo corrijas.",
      };
    }
    const merged: Record<string, KeyBinding | null> = { ...defaults };
    for (const act of DEFAULT_ACTIONS) {
      if (Object.prototype.hasOwnProperty.call(parsed, act.id)) {
        const val = parsed[act.id];
        if (val === null) {
          merged[act.id] = null;
        } else if (
          typeof val === "object" &&
          val !== null &&
          typeof (val as KeyBinding).code === "string"
        ) {
          const kb = val as KeyBinding;
          merged[act.id] = {
            code: kb.code,
            key: typeof kb.key === "string" ? kb.key : kb.code,
            ctrl: Boolean(kb.ctrl),
            shift: Boolean(kb.shift),
            alt: Boolean(kb.alt),
            meta: Boolean(kb.meta),
          };
        }
      }
    }
    return { bindings: merged, warning: null };
  } catch (err) {
    const msg = String(err);
    const match = msg.match(/line (\d+)/i);
    const lineNum = match ? match[1] : "1";
    return {
      bindings: defaults,
      warning: `keybindings.json tiene un error en la línea ${lineNum}; uso los atajos de fábrica hasta que lo corrijas.`,
    };
  }
}

export function serializeKeybindingsDiff(
  bindings: Record<string, KeyBinding | null>,
): string {
  const diff: Record<string, KeyBinding | null> = {};
  for (const act of DEFAULT_ACTIONS) {
    const cur = bindings[act.id];
    if (!bindingsEqual(cur, act.defaultBinding)) {
      diff[act.id] = cur ?? null;
    }
  }
  return JSON.stringify(diff, null, 2);
}
