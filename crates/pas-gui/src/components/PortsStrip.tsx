import { useEffect, useRef, useState } from "react";
import { es } from "../i18n/es";
import {
  buildOutOfBlockNotice,
  filterVisiblePorts,
  portPillKind,
  type ListeningPort,
} from "../state/ports";

interface PortsStripProps {
  listening: ListeningPort[];
  block: [number, number] | null;
  onOpenUrl: (url: string) => void;
  onFillComposer?: (text: string) => void;
}

export function PortsStrip({
  listening,
  block,
  onOpenUrl,
  onFillComposer,
}: PortsStripProps) {
  const [ignoredPids, setIgnoredPids] = useState<Set<number>>(() => new Set());
  const [openPort, setOpenPort] = useState<number | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);

  const visible = filterVisiblePorts(listening, ignoredPids);

  useEffect(() => {
    if (openPort === null) return;
    if (!visible.some((p) => p.port === openPort && !p.in_block)) {
      setOpenPort(null);
      return;
    }

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpenPort(null);
      }
    }
    function onPointerDown(e: MouseEvent) {
      if (!stripRef.current) return;
      if (!stripRef.current.contains(e.target as Node)) {
        setOpenPort(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [openPort, visible]);

  if (visible.length === 0) {
    return null;
  }

  return (
    <div ref={stripRef} className="pas-ports" data-testid="ports-strip">
      {visible.map((p) => {
        const kind = portPillKind(p);
        if (kind === "ok") {
          const url = `http://127.0.0.1:${p.port}`;
          return (
            <button
              key={`${p.port}-${p.pid}`}
              type="button"
              className="pas-pt"
              title={p.cmdline || `${p.comm} (${url})`}
              onClick={() => onOpenUrl(url)}
            >
              <i aria-hidden="true" />
              <span className="pas-pt-port">:{p.port}</span>
              <span>{p.comm}</span>
            </button>
          );
        }

        const isOpen = openPort === p.port;
        return (
          <span key={`${p.port}-${p.pid}`} className="pas-pt-wrap">
            <button
              type="button"
              className="pas-pt bad"
              aria-expanded={isOpen}
              aria-haspopup="dialog"
              title={p.cmdline || p.comm}
              onClick={() => setOpenPort((cur) => (cur === p.port ? null : p.port))}
            >
              <i aria-hidden="true" />
              <span className="pas-pt-port">:{p.port}</span>
              <span>{es.ports.outOfBlock}</span>
            </button>
            {isOpen && (
              <div
                className="pas-ports-pop"
                role="dialog"
                aria-label={es.ports.outOfBlockTitle(p.port)}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <h4>{es.ports.outOfBlockTitle(p.port)}</h4>
                <p>{es.ports.outOfBlockDesc(p.comm, block)}</p>
                <div className="pas-ports-who">{p.cmdline || p.comm}</div>
                <div className="pas-ports-pop-actions">
                  {onFillComposer && (
                    <button
                      type="button"
                      className="pas-btn"
                      onClick={() => {
                        onFillComposer(buildOutOfBlockNotice(p.port, block));
                        setOpenPort(null);
                      }}
                    >
                      {es.ports.notifyAgent}
                    </button>
                  )}
                  <button
                    type="button"
                    className="pas-btn pas-btn-ghost"
                    onClick={() => {
                      setIgnoredPids((prev) => {
                        const next = new Set(prev);
                        next.add(p.pid);
                        return next;
                      });
                      setOpenPort(null);
                    }}
                  >
                    {es.ports.ignore}
                  </button>
                </div>
              </div>
            )}
          </span>
        );
      })}
    </div>
  );
}
