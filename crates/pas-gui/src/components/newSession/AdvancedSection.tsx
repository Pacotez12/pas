import { useEffect, useRef, useState } from "react";
import { CaretDown, CaretRight, Check } from "@phosphor-icons/react";
import type { ClaudeConversation } from "../../api/pas";
import { es } from "../../i18n/es";

const MONTHS_ES = [
  "ene",
  "feb",
  "mar",
  "abr",
  "may",
  "jun",
  "jul",
  "ago",
  "sep",
  "oct",
  "nov",
  "dic",
];

function formatConvDateShort(epochSec: number): string {
  if (!epochSec) return "";
  const d = new Date(epochSec * 1000);
  return `${d.getDate()} ${MONTHS_ES[d.getMonth()]}`;
}

function formatConvDateFull(epochSec: number): string {
  if (!epochSec) return "";
  const d = new Date(epochSec * 1000);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getDate()} ${MONTHS_ES[d.getMonth()]} ${hh}:${mm}`;
}

interface AdvancedSectionProps {
  expanded: boolean;
  onToggle: () => void;
  showNewBranchField: boolean;
  wtBranch: string;
  wtBranchPlaceholder: string;
  onWtBranchChange: (value: string) => void;
  title: string;
  titlePlaceholder: string;
  onTitleChange: (value: string) => void;
  firstMessage: string;
  firstMessagePlaceholder?: string;
  onFirstMessageChange: (value: string) => void;
  canSplit: boolean;
  openInSplit: boolean;
  onOpenInSplitChange: (value: boolean) => void;
  showConversationPicker: boolean;
  conversations: ClaudeConversation[];
  conversationId: string | null;
  loadingConvs: boolean;
  onConversationChange: (id: string | null) => void;
}

export function AdvancedSection({
  expanded,
  onToggle,
  showNewBranchField,
  wtBranch,
  wtBranchPlaceholder,
  onWtBranchChange,
  title,
  titlePlaceholder,
  onTitleChange,
  firstMessage,
  firstMessagePlaceholder,
  onFirstMessageChange,
  canSplit,
  openInSplit,
  onOpenInSplitChange,
  showConversationPicker,
  conversations,
  conversationId,
  loadingConvs,
  onConversationChange,
}: AdvancedSectionProps) {
  const [convOpen, setConvOpen] = useState(false);
  const convWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!convOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (convWrapRef.current && !convWrapRef.current.contains(e.target as Node)) {
        setConvOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [convOpen]);

  const selectedConv = conversations.find((c) => c.id === conversationId) ?? null;

  return (
    <div className="pas-ns-adv-wrap">
      <button
        type="button"
        className="pas-ns-adv-btn"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        {expanded ? (
          <CaretDown size={14} aria-hidden="true" />
        ) : (
          <CaretRight size={14} aria-hidden="true" />
        )}
        <span>{es.newSessionDialog.advancedToggle}</span>
      </button>

      {expanded && (
        <div className="pas-ns-adv-body">
          <div className={showNewBranchField ? "pas-ns-g2" : "pas-ns-field"}>
            {showNewBranchField && (
              <div className="pas-ns-field">
                <label htmlFor="ns-wt-branch">{es.newSessionDialog.branchNewLabel}</label>
                <input
                  id="ns-wt-branch"
                  className="pas-input pas-ns-mono"
                  type="text"
                  value={wtBranch}
                  placeholder={wtBranchPlaceholder || es.newSessionDialog.branchPlaceholder}
                  onChange={(e) => onWtBranchChange(e.target.value)}
                />
              </div>
            )}

            <div className="pas-ns-field">
              <label htmlFor="ns-title">{es.newSessionDialog.titleLabel}</label>
              <input
                id="ns-title"
                className="pas-input"
                type="text"
                value={title}
                placeholder={titlePlaceholder || es.newSessionDialog.titlePlaceholder}
                onChange={(e) => onTitleChange(e.target.value)}
              />
            </div>
          </div>

          {showConversationPicker && (
            <div className="pas-ns-field" ref={convWrapRef}>
              <label id="ns-conv-label">{es.newSessionDialog.conversationLabel}</label>
              <div className="pas-select-wrap">
                <button
                  type="button"
                  role="combobox"
                  aria-labelledby="ns-conv-label"
                  aria-expanded={convOpen}
                  aria-haspopup="listbox"
                  className="pas-ns-fld"
                  onClick={() => setConvOpen((v) => !v)}
                >
                  <span className="pas-ns-fld-val">
                    {selectedConv
                      ? `${selectedConv.title}${
                          selectedConv.modified_at
                            ? ` · ${formatConvDateShort(selectedConv.modified_at)}`
                            : ""
                        }`
                      : loadingConvs
                        ? es.newSessionDialog.loadingConversations
                        : es.newSessionDialog.newConversation}
                  </span>
                  <CaretDown size={15} className="pas-ns-caret" aria-hidden="true" />
                </button>

                {convOpen && (
                  <div className="pas-ns-popover" role="listbox" aria-labelledby="ns-conv-label">
                    <div className="pas-ns-pop-scroll">
                      <button
                        type="button"
                        role="option"
                        aria-selected={conversationId === null}
                        className={`pas-ns-it${conversationId === null ? " is-hov" : ""}`}
                        onClick={() => {
                          onConversationChange(null);
                          setConvOpen(false);
                        }}
                      >
                        <span className="pas-ns-it-name">
                          {es.newSessionDialog.newConversation}
                        </span>
                        {conversationId === null && (
                          <Check size={15} className="pas-ns-it-chk" aria-hidden="true" />
                        )}
                      </button>
                      {conversations.map((conv) => {
                        const isSel = conv.id === conversationId;
                        return (
                          <button
                            key={conv.id}
                            type="button"
                            role="option"
                            aria-selected={isSel}
                            className={`pas-ns-it${isSel ? " is-hov" : ""}`}
                            onClick={() => {
                              onConversationChange(conv.id);
                              setConvOpen(false);
                            }}
                          >
                            <span className="pas-ns-it-name">{conv.title}</span>
                            <span className="pas-ns-it-meta">
                              {formatConvDateFull(conv.modified_at)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="pas-ns-field">
            <label htmlFor="ns-first-msg">
              <span>{es.newSessionDialog.firstMessageLabel}</span>{" "}
              <span className="pas-ns-opt">{es.newSessionDialog.optionalTag}</span>
            </label>
            <textarea
              id="ns-first-msg"
              className="pas-input pas-ns-ta"
              rows={3}
              value={firstMessage}
              placeholder={firstMessagePlaceholder || es.newSessionDialog.firstMessagePlaceholder}
              onChange={(e) => onFirstMessageChange(e.target.value)}
            />
          </div>

          {canSplit && (
            <label className="pas-check pas-ns-check">
              <input
                type="checkbox"
                checked={openInSplit}
                onChange={(e) => onOpenInSplitChange(e.target.checked)}
              />
              <span>{es.newSessionDialog.openInSplit}</span>
            </label>
          )}
        </div>
      )}
    </div>
  );
}
