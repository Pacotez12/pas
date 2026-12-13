// Auditoría automática de desbordes (plan 2026-12-07, Tarea 2b). Escrita por el orquestador.
// Devuelve [] si nada visible se sale de su caja, se corta o se pisa con un hermano.
type B = WebdriverIO.Browser;

export interface OverflowIssue {
  selector: string;
  text: string;
  kind: "sale-del-padre" | "cortado" | "pisado" | "scroll-lateral";
  px: number;
}

export async function auditOverflow(browser: B, rootSelector = "body"): Promise<OverflowIssue[]> {
  return (await browser.execute((rootSel: string) => {
    const out: { selector: string; text: string; kind: string; px: number }[] = [];
    const root = document.querySelector(rootSel);
    if (!root) return out;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;

    const describe = (el: Element): string => {
      const parts: string[] = [];
      let cur: Element | null = el;
      for (let i = 0; cur && i < 3; i++, cur = cur.parentElement) {
        const tid = cur.getAttribute("data-testid");
        const cls = [...cur.classList].filter((c) => c.startsWith("pas-")).slice(0, 2).join(".");
        parts.unshift(tid ? `[data-testid="${tid}"]` : `${cur.tagName.toLowerCase()}${cls ? "." + cls : ""}`);
      }
      return parts.join(" > ");
    };
    const visible = (el: Element): boolean => {
      const h = el as HTMLElement;
      if (h.offsetParent === null && getComputedStyle(h).position !== "fixed") return false;
      const r = h.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const cs = getComputedStyle(h);
      return cs.visibility !== "hidden" && cs.opacity !== "0";
    };
    // Lo que está fuera de un scroller a propósito (scroll interno) no cuenta como desborde.
    const insideScroller = (el: Element): boolean => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (/(auto|scroll)/.test(cs.overflowX + cs.overflowY)) return true;
      }
      return false;
    };
    const clipParent = (el: Element): Element | null => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowX !== "visible" || cs.overflowY !== "visible") return p;
      }
      return null;
    };
    const interactive = "button, [role=button], [role=tab], a, .pas-chip, [class*='-chip'], [class*='-btn']";

    for (const el of root.querySelectorAll(interactive + ", h1, h2, h3, label, .pas-pane-header > *")) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      const text = ((el as HTMLElement).innerText || el.getAttribute("aria-label") || "").trim().slice(0, 40);

      // sale-del-padre: más allá de la ventana o de su contenedor recortante.
      if (!insideScroller(el)) {
        let px = Math.max(r.right - vw, -r.left, r.bottom - vh, 0);
        const cp = clipParent(el);
        if (cp) {
          const pr = cp.getBoundingClientRect();
          px = Math.max(px, r.right - pr.right, pr.left - r.left, r.bottom - pr.bottom, pr.top - r.top);
        }
        if (px > 1) out.push({ selector: describe(el), text, kind: "sale-del-padre", px: Math.round(px) });
      }

      // cortado: botón/chip con contenido más ancho que su caja y sin "…".
      if (el.matches(interactive)) {
        const h = el as HTMLElement;
        const cs = getComputedStyle(h);
        const ell = cs.textOverflow === "ellipsis" || [...h.querySelectorAll("*")].some((c) => getComputedStyle(c).textOverflow === "ellipsis");
        if (h.scrollWidth > h.clientWidth + 1 && !ell) {
          out.push({ selector: describe(el), text, kind: "cortado", px: h.scrollWidth - h.clientWidth });
        }
      }
    }

    // scroll-lateral: un contenedor con scroll que quedó más ancho que su caja (la vista se corre
    // de costado). Los scrollers horizontales a propósito llevan data-scroll-x.
    for (const el of root.querySelectorAll("*")) {
      if (el.closest("svg, .xterm, textarea, input, pre, code, .pas-md, [data-scroll-x]")) continue;
      const h = el as HTMLElement;
      if (h.scrollWidth <= h.clientWidth + 1 || !visible(el)) continue;
      const cs = getComputedStyle(h);
      if (!/(auto|scroll)/.test(cs.overflowX)) continue;
      out.push({ selector: describe(el) + (h.className ? ` .${String(h.className).split(" ")[0]}` : ""), text: "", kind: "scroll-lateral", px: h.scrollWidth - h.clientWidth });
    }

    // pisado: botones/chips hermanos que se intersectan.
    const seen = new Set<Element>();
    for (const el of root.querySelectorAll(interactive)) {
      const parent = el.parentElement;
      if (!parent || seen.has(parent)) continue;
      seen.add(parent);
      const sibs = [...parent.children].filter((c) => c.matches(interactive) && visible(c));
      for (let i = 0; i < sibs.length; i++) {
        for (let j = i + 1; j < sibs.length; j++) {
          const a = sibs[i].getBoundingClientRect();
          const b = sibs[j].getBoundingClientRect();
          const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (w > 1 && h > 1) {
            out.push({ selector: describe(sibs[j]), text: ((sibs[j] as HTMLElement).innerText || "").trim().slice(0, 40), kind: "pisado", px: Math.round(Math.min(w, h)) });
          }
        }
      }
    }
    // texto-pisado: textos cercanos (mismo padre o abuelo) cuya parte VISIBLE se cruza, p. ej. un título sin "…" que pasa por debajo de la hora.
    // Vale también dentro de scrollers (barra lateral, listas): ahí el scroll es vertical, no excusa que dos textos se encimen.
    const visibleTextRect = (el: Element): DOMRect | null => {
      const range = document.createRange();
      let rect: DOMRect | null = null;
      for (const n of Array.from(el.childNodes)) {
        if (n.nodeType !== Node.TEXT_NODE || !(n.textContent || "").trim()) continue;
        range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        rect = rect ? new DOMRect(Math.min(rect.left, r.left), Math.min(rect.top, r.top), Math.max(rect.right, r.right) - Math.min(rect.left, r.left), Math.max(rect.bottom, r.bottom) - Math.min(rect.top, r.top)) : r;
      }
      if (!rect) return null;
      let l = rect.left, t = rect.top, r = rect.right, b = rect.bottom;
      for (let p: Element | null = el; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
          const pr = p.getBoundingClientRect();
          l = Math.max(l, pr.left); t = Math.max(t, pr.top); r = Math.min(r, pr.right); b = Math.min(b, pr.bottom);
        }
      }
      return r - l > 0 && b - t > 0 ? new DOMRect(l, t, r - l, b - t) : null;
    };
    const texts: { el: Element; r: DOMRect }[] = [];
    for (const el of root.querySelectorAll("*")) {
      if (el.closest("svg, .xterm, textarea, input, pre, code, .pas-md")) continue;
      if (!visible(el)) continue;
      const r = visibleTextRect(el);
      if (r) texts.push({ el, r });
    }
    const near = (a: Element, b: Element) => {
      const pa = [a.parentElement, a.parentElement?.parentElement];
      return pa.some((p) => p && p.contains(b));
    };
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        const A = texts[i], B = texts[j];
        if (A.el.contains(B.el) || B.el.contains(A.el) || !near(A.el, B.el)) continue;
        const w = Math.min(A.r.right, B.r.right) - Math.max(A.r.left, B.r.left);
        const h = Math.min(A.r.bottom, B.r.bottom) - Math.max(A.r.top, B.r.top);
        // Solo cuenta si comparten más de la mitad del alto (mismo renglón): el interlineado alto de números grandes no es un choque.
        if (w > 2 && h > 0.5 * Math.min(A.r.height, B.r.height)) {
          out.push({ selector: describe(B.el), text: `${(A.el.textContent || "").trim().slice(0, 25)} ⟷ ${(B.el.textContent || "").trim().slice(0, 25)}`, kind: "pisado", px: Math.round(Math.min(w, h)) });
        }
      }
    }
    return out;
  }, rootSelector)) as OverflowIssue[];
}

export function formatIssues(where: string, issues: OverflowIssue[]): string {
  return issues.map((i) => `${where}: ${i.kind} ${i.px}px · ${i.selector} · "${i.text}"`).join("\n");
}
