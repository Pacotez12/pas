import { useEffect, useRef, useState } from "react";
import {
  api,
  type AccountInfo,
  type ProjectInfo,
  type SessionInfo,
} from "../api/pas";
import {
  createInitialChatState,
  hydrateChatHistory,
  reduceChatEvent,
  type ChatItem,
} from "./chat";
import { loadSeen, OVERVIEW_SEEN_KEY } from "./overview";
import { applySessionStateEvent } from "./sidebar";

export function useLiveOverviewData(options: { withChat: boolean }) {
  const { withChat } = options;
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [accounts, setAccounts] = useState<AccountInfo[]>([]);
  const [chatBySession, setChatBySession] = useState<Map<string, ChatItem[]>>(
    () => new Map(),
  );
  const [seenAt, setSeenAt] = useState<Record<string, number>>(() => loadSeen());
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const hydratedChatIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === OVERVIEW_SEEN_KEY) {
        setSeenAt(loadSeen());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const [nextSessions, nextProjects, nextAccounts] = await Promise.all([
          api.listSessions(),
          api.listProjects(),
          api.listAccounts(),
        ]);
        if (cancelled) return;
        setSessions(nextSessions);
        setProjects(nextProjects);
        setAccounts(nextAccounts);
      } catch (err) {
        if (!cancelled) {
          setErrorBanner(String(err));
        }
      }
    };
    void refresh();

    let unState: (() => void) | undefined;
    let unCreated: (() => void) | undefined;
    let unRemoved: (() => void) | undefined;
    let unConn: (() => void) | undefined;
    let unChat: (() => void) | undefined;

    void (async () => {
      unState = await api.onState((ev) => {
        if (cancelled) return;
        setSessions((prev) =>
          prev.map((s) => (s.id === ev.id ? applySessionStateEvent(s, ev) : s)),
        );
      });
      unCreated = await api.onCreated((ev) => {
        if (cancelled) return;
        setSessions((prev) =>
          prev.some((s) => s.id === ev.info.id) ? prev : [...prev, ev.info],
        );
      });
      unRemoved = await api.onRemoved((ev) => {
        if (cancelled) return;
        setSessions((prev) => prev.filter((s) => s.id !== ev.id));
      });
      unConn = await api.onConnection((status) => {
        if (cancelled || status !== "connected") return;
        void refresh();
      });
      if (withChat) {
        unChat = await api.onChatEvent((ev) => {
          if (cancelled) return;
          setChatBySession((prev) => {
            const existing = prev.get(ev.id) ?? [];
            const nextState = reduceChatEvent(
              { ...createInitialChatState(), items: existing },
              ev.event,
            );
            const next = new Map(prev);
            next.set(ev.id, nextState.items);
            return next;
          });
        });
      }
    })();

    return () => {
      cancelled = true;
      unState?.();
      unCreated?.();
      unRemoved?.();
      unConn?.();
      unChat?.();
    };
  }, [withChat]);

  useEffect(() => {
    if (!withChat) return;
    for (const s of sessions) {
      if (s.mode !== "chat" || hydratedChatIdsRef.current.has(s.id)) continue;
      hydratedChatIdsRef.current.add(s.id);
      void api
        .chatHistory(s.id)
        .then((history) => {
          setChatBySession((prev) => {
            const next = new Map(prev);
            next.set(s.id, hydrateChatHistory(history, []).items);
            return next;
          });
        })
        .catch(() => {});
    }
  }, [withChat, sessions]);

  const projectsById = new Map<string, ProjectInfo>();
  for (const p of projects) projectsById.set(p.id, p);

  const accountsById = new Map<string, AccountInfo>();
  for (const a of accounts) accountsById.set(a.id, a);

  return {
    sessions,
    projectsById,
    accountsById,
    chatBySession,
    seenAt,
    setSeenAt,
    errorBanner,
    setErrorBanner,
  };
}
