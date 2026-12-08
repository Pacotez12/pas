import { useState } from "react";
import { WarningCircle, X } from "@phosphor-icons/react";
import { api, type PermissionChoice } from "../api/pas";
import { es } from "../i18n/es";
import { markAllSeen, markSeen } from "../state/overview";
import { loadSidebarViewMode, saveSidebarViewMode } from "../state/sidebar";
import { useLiveOverviewData } from "../state/useLiveOverviewData";
import { Overview } from "./Overview";

export function TodosWindow() {
  const [viewMode, setViewMode] = useState(() => loadSidebarViewMode());
  const {
    sessions,
    projectsById,
    accountsById,
    chatBySession,
    seenAt,
    setSeenAt,
    errorBanner,
    setErrorBanner,
  } = useLiveOverviewData({ withChat: true });

  return (
    <div className="pas-shell">
      <main className="pas-main">
        {errorBanner && (
          <div className="pas-error-bar" role="alert">
            <WarningCircle size={16} style={{ flex: "none", marginTop: 1 }} />
            <span>{errorBanner}</span>
            <button
              type="button"
              className="pas-pane-btn"
              aria-label={es.errors.dismiss}
              onClick={() => setErrorBanner(null)}
            >
              <X size={16} />
            </button>
          </div>
        )}
        <Overview
          sessions={sessions}
          projectsById={projectsById}
          accountsById={accountsById}
          chatBySession={chatBySession}
          seenAt={seenAt}
          viewMode={viewMode}
          isDetachedWindow
          onChangeViewMode={(next) => {
            setViewMode(next);
            saveSidebarViewMode(next);
          }}
          onOpenSession={(sessionId) => {
            setSeenAt((prev) => markSeen(sessionId, Date.now(), prev));
            void api.focusSession(sessionId).catch((err) => {
              setErrorBanner(
                es.errors.actionFailed("enfocar la sesión", String(err)),
              );
            });
          }}
          onPermission={(sessionId, requestId, choice: PermissionChoice) => {
            void api.chatPermission(sessionId, requestId, choice).catch((err) => {
              setErrorBanner(
                es.errors.actionFailed("responder el permiso", String(err)),
              );
            });
          }}
          onReopenSession={(sessionId) => {
            setSeenAt((prev) => markSeen(sessionId, Date.now(), prev));
            void api.focusSession(sessionId);
          }}
          onMarkAllSeen={(ids) => {
            setSeenAt((prev) => markAllSeen(ids, Date.now(), prev));
          }}
          onNewSession={() => {
            void api.focusSession("");
          }}
        />
      </main>
    </div>
  );
}
