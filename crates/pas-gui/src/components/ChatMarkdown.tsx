import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { Check, Copy } from "@phosphor-icons/react";
import { tokenizeText } from "../state/pathDetect";
import {
  splitTextWithHighlights,
  type ItemHighlightRange,
} from "../state/chatFind";
import { es } from "../i18n/es";

export interface ChatMarkdownProps {
  text: string;
  onOpenFile: (rawPath: string, line?: number) => void;
  onOpenUrl: (url: string) => void;
  highlights?: readonly ItemHighlightRange[];
  currentHitIndex?: number;
}

interface HastPosition {
  start?: { offset?: number };
  end?: { offset?: number };
}

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  position?: HastPosition;
}

const TABLE_STRUCTURAL_TAGS = new Set([
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
]);

export function HighlightedText({
  text,
  ranges,
  currentHitIndex,
}: {
  text: string;
  ranges?: readonly ItemHighlightRange[];
  currentHitIndex?: number;
}) {
  if (!ranges || ranges.length === 0) {
    return <>{text}</>;
  }
  const segments = splitTextWithHighlights(text, ranges, currentHitIndex ?? -1);
  return (
    <>
      {segments.map((seg, i) =>
        seg.hitIndex !== null ? (
          <mark
            key={i}
            className={`pas-find-hit${seg.isCurrent ? " is-current" : ""}`}
            data-hit-index={seg.hitIndex}
          >
            {seg.text}
          </mark>
        ) : (
          <Fragment key={i}>{seg.text}</Fragment>
        ),
      )}
    </>
  );
}

export function sliceHighlights(
  highlights: readonly ItemHighlightRange[] | undefined,
  startOffset: number,
  endOffset: number,
): ItemHighlightRange[] | undefined {
  if (!highlights || highlights.length === 0) return undefined;
  const sliced: ItemHighlightRange[] = [];
  for (const h of highlights) {
    const s = Math.max(h.start, startOffset);
    const e = Math.min(h.end, endOffset);
    if (e > s) {
      sliced.push({
        start: s - startOffset,
        end: e - startOffset,
        hitIndex: h.hitIndex,
      });
    }
  }
  return sliced.length > 0 ? sliced : undefined;
}

export function LinkedText({
  text,
  onOpenFile,
  onOpenUrl,
  highlights,
  currentHitIndex,
}: {
  text: string;
  onOpenFile: (rawPath: string, line?: number) => void;
  onOpenUrl: (url: string) => void;
  highlights?: readonly ItemHighlightRange[];
  currentHitIndex?: number;
}) {
  const tokens = tokenizeText(text);
  let cursor = 0;
  return (
    <>
      {tokens.map((tok, i) => {
        const tokStart = cursor;
        const tokEnd = tokStart + tok.text.length;
        cursor = tokEnd;
        const tokHighlights = sliceHighlights(highlights, tokStart, tokEnd);
        if (tok.kind === "text") {
          return (
            <HighlightedText
              key={i}
              text={tok.text}
              ranges={tokHighlights}
              currentHitIndex={currentHitIndex}
            />
          );
        }
        if (tok.kind === "url") {
          return (
            <button
              key={i}
              type="button"
              className="pas-lnkp"
              onClick={(e) => {
                e.stopPropagation();
                onOpenUrl(tok.url);
              }}
            >
              <HighlightedText
                text={tok.text}
                ranges={tokHighlights}
                currentHitIndex={currentHitIndex}
              />
            </button>
          );
        }
        return (
          <button
            key={i}
            type="button"
            className="pas-lnkp"
            onClick={(e) => {
              e.stopPropagation();
              onOpenFile(tok.path, tok.line);
            }}
          >
            <HighlightedText
              text={tok.text}
              ranges={tokHighlights}
              currentHitIndex={currentHitIndex}
            />
          </button>
        );
      })}
    </>
  );
}

function collectHastText(node: HastNode): string {
  if (node.type === "text" || node.type === "raw") {
    return node.value ?? "";
  }
  if (!node.children) return "";
  let out = "";
  for (const child of node.children) {
    out += collectHastText(child);
  }
  return out;
}

interface TextPassContext {
  inPre: boolean;
  inCode: boolean;
  inLink: boolean;
  inTableStruct: boolean;
  preCursor?: { value: number };
}

/**
 * Convierte HTML crudo en texto plano (preservando su posición) y envuelve los
 * nodos de texto en `<pas-text>` con su offset en el Markdown original para
 * habilitar rutas/URLs clicables y marcas de búsqueda sin romper tablas ni código.
 */
function rehypePasText(rawText: string) {
  const visitChildren = (parent: HastNode, ctx: TextPassContext) => {
    if (!parent.children) return;
    for (let i = 0; i < parent.children.length; i += 1) {
      const child = parent.children[i];
      let wasRaw = false;
      if (child.type === "raw") {
        wasRaw = true;
        parent.children[i] = {
          type: "text",
          value: child.value ?? "",
          position: child.position,
        };
      }
      const cur = parent.children[i];
      if (cur.type === "text") {
        if (ctx.inTableStruct) continue;
        const value = cur.value ?? "";
        if (!value) continue;

        if (ctx.inPre) {
          if (!ctx.preCursor) continue;
          const startOffset = ctx.preCursor.value;
          ctx.preCursor.value += value.length;
          parent.children[i] = {
            type: "element",
            tagName: "pas-text",
            properties: {
              "data-start": startOffset,
              "data-mode": "highlight",
            },
            children: [{ type: "text", value }],
          };
          continue;
        }

        const posStart = cur.position?.start?.offset;
        if (typeof posStart !== "number") continue;

        let startOffset = posStart;
        const posEnd = cur.position?.end?.offset;
        if (ctx.inCode && typeof posEnd === "number") {
          // remark asigna al texto de código en línea el rango incluyendo comillas invertidas.
          const rel = rawText.slice(posStart, posEnd).indexOf(value);
          if (rel >= 0) startOffset = posStart + rel;
        }

        parent.children[i] = {
          type: "element",
          tagName: "pas-text",
          properties: {
            "data-start": startOffset,
            "data-mode": ctx.inLink || wasRaw ? "highlight" : "link",
          },
          children: [{ type: "text", value }],
        };
        continue;
      }

      if (cur.type === "element") {
        const tag = cur.tagName ?? "";
        if (tag === "pre") {
          const fullCode = collectHastText(cur);
          const preStart = cur.position?.start?.offset;
          const preEnd = cur.position?.end?.offset;
          let preCursor: { value: number } | undefined;
          if (
            typeof preStart === "number" &&
            typeof preEnd === "number" &&
            fullCode
          ) {
            const rel = rawText.slice(preStart, preEnd).indexOf(fullCode);
            if (rel >= 0) {
              preCursor = { value: preStart + rel };
            }
          }
          visitChildren(cur, {
            inPre: true,
            inCode: true,
            inLink: ctx.inLink,
            inTableStruct: false,
            preCursor,
          });
          continue;
        }

        visitChildren(cur, {
          inPre: ctx.inPre,
          inCode: ctx.inCode || tag === "code",
          inLink: ctx.inLink || tag === "a",
          inTableStruct: TABLE_STRUCTURAL_TAGS.has(tag),
          preCursor: ctx.preCursor,
        });
      }
    }
  };

  return (tree: HastNode) => {
    visitChildren(tree, {
      inPre: false,
      inCode: false,
      inLink: false,
      inTableStruct: false,
    });
  };
}

function extractCodeBlockInfo(preNode: HastNode | undefined): {
  lang: string;
  codeText: string;
} {
  const codeNode = preNode?.children?.find(
    (c) => c.type === "element" && c.tagName === "code",
  );
  const classList = Array.isArray(codeNode?.properties?.className)
    ? (codeNode.properties.className as unknown[])
    : [];
  let lang = "";
  for (const cls of classList) {
    if (typeof cls === "string" && cls.startsWith("language-")) {
      lang = cls.slice("language-".length);
      break;
    }
  }
  const rawCode = codeNode
    ? collectHastText(codeNode)
    : preNode
      ? collectHastText(preNode)
      : "";
  return { lang, codeText: rawCode.replace(/\n$/, "") };
}

function CodeBlock({
  node,
  children,
}: {
  node?: HastNode;
  children?: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const { lang, codeText } = useMemo(() => extractCodeBlockInfo(node), [node]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = () => {
    const write = navigator.clipboard?.writeText(codeText);
    void Promise.resolve(write)
      .then(() => {
        setCopied(true);
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          setCopied(false);
          timerRef.current = null;
        }, 1500);
      })
      .catch(() => {});
  };

  return (
    <pre data-lang={lang}>
      <div className="pas-md-code-hd">
        <span>{lang || es.md.codeFallbackLang}</span>
        <button
          type="button"
          className={`pas-md-copy${copied ? " is-copied" : ""}`}
          data-testid="md-copy"
          aria-label={es.md.copyCode}
          onClick={handleCopy}
        >
          {copied ? (
            <Check size={12} weight="bold" aria-hidden="true" />
          ) : (
            <Copy size={12} aria-hidden="true" />
          )}
          <span>{copied ? es.md.copied : es.md.copy}</span>
        </button>
      </div>
      {children}
    </pre>
  );
}

interface PasTextProps {
  children?: ReactNode;
  "data-start"?: number | string;
  "data-mode"?: string;
}

const REMARK_PLUGINS = [remarkGfm];

export function ChatMarkdown({
  text,
  onOpenFile,
  onOpenUrl,
  highlights,
  currentHitIndex,
}: ChatMarkdownProps) {
  const rehypePlugins = useMemo(
    () => [rehypeHighlight, [rehypePasText, text] as [typeof rehypePasText, string]],
    [text],
  );

  const components = useMemo(() => {
    const map: Components & {
      "pas-text": (props: PasTextProps) => ReactNode;
    } = {
      a: ({ href, children }: ComponentPropsWithoutRef<"a">) => (
        <a
          href={href}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (href) onOpenUrl(href);
          }}
        >
          {children}
        </a>
      ),
      pre: ({
        node,
        children,
      }: ComponentPropsWithoutRef<"pre"> & { node?: unknown }) => (
        <CodeBlock node={node as HastNode | undefined}>{children}</CodeBlock>
      ),
      table: ({ children }: ComponentPropsWithoutRef<"table">) => (
        <div className="pas-md-table-wrap">
          <table>{children}</table>
        </div>
      ),
      "pas-text": ({
        children,
        "data-start": dataStart,
        "data-mode": dataMode,
      }: PasTextProps) => {
        const value = typeof children === "string" ? children : "";
        if (!value) return <>{children}</>;
        const startOffset =
          typeof dataStart === "number" ? dataStart : Number(dataStart);
        const nodeHighlights = Number.isFinite(startOffset)
          ? sliceHighlights(highlights, startOffset, startOffset + value.length)
          : undefined;
        if (dataMode === "highlight") {
          return (
            <HighlightedText
              text={value}
              ranges={nodeHighlights}
              currentHitIndex={currentHitIndex}
            />
          );
        }
        return (
          <LinkedText
            text={value}
            onOpenFile={onOpenFile}
            onOpenUrl={onOpenUrl}
            highlights={nodeHighlights}
            currentHitIndex={currentHitIndex}
          />
        );
      },
    };
    return map as Components;
  }, [onOpenFile, onOpenUrl, highlights, currentHitIndex]);

  return (
    <div className="pas-md">
      <Markdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {text}
      </Markdown>
    </div>
  );
}
