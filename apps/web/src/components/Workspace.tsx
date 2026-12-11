"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Conversation, type Doc, type Message, type User } from "@/lib/api";
import { Chat } from "./Chat";
import { DocumentList } from "./DocumentList";

export function Workspace({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | undefined>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [scope, setScope] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadDocs = useCallback(async () => {
    const r = await api.documents();
    setDocs(r.documents);
    // Drop deleted documents from the scope filter.
    setScope((s) => s.filter((id) => r.documents.some((d) => d.id === id)));
    return r.documents;
  }, []);

  const loadConversations = useCallback(async () => {
    setConversations((await api.conversations()).conversations);
  }, []);

  const openConversation = useCallback(async (id: string | undefined) => {
    setActiveId(id);
    setMessages(id ? (await api.conversation(id)).messages : []);
  }, []);

  // Poll while anything is still processing.
  useEffect(() => {
    if (pollRef.current) clearTimeout(pollRef.current);
    if (docs.some((d) => d.status === "processing")) {
      pollRef.current = setTimeout(() => void loadDocs(), 2000);
    }
    return () => {
      if (pollRef.current) clearTimeout(pollRef.current);
    };
  }, [docs, loadDocs]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.documents(), api.conversations()])
      .then(([d, c]) => {
        if (cancelled) return;
        setDocs(d.documents);
        setConversations(c.conversations);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleUpload(files: FileList) {
    setNotice(null);
    for (const file of Array.from(files)) {
      try {
        const r = await api.upload(file);
        if (r.replaced) {
          setNotice(`"${r.document.name}" replaced the previous version (now v${r.document.version}). Answers will only use the new version.`);
        }
      } catch (err) {
        setNotice(`${file.name}: ${err instanceof Error ? err.message : "upload failed"}`);
      }
      await loadDocs();
    }
  }

  async function handleDelete(doc: Doc) {
    const ok = window.confirm(
      `Delete "${doc.name}"?\n\nThis permanently removes the document, its search index, and any answers that used it. This cannot be undone.`,
    );
    if (!ok) return;
    await api.deleteDocument(doc.id);
    await loadDocs();
    // Answers that used it are now redacted; refresh the open conversation.
    if (activeId) await openConversation(activeId);
  }

  async function handleAsk(question: string) {
    const r = await api.ask(question, activeId, scope);
    if (!activeId) {
      setActiveId(r.conversationId);
      void loadConversations();
    }
    setMessages((m) => [...m, ...r.messages]);
  }

  async function handleDeleteConversation(id: string) {
    if (!window.confirm("Delete this conversation?")) return;
    await api.deleteConversation(id);
    if (id === activeId) await openConversation(undefined);
    await loadConversations();
  }

  const readyCount = docs.filter((d) => d.status === "ready").length;

  return (
    <div className="flex h-full">
      <aside className="flex w-80 shrink-0 flex-col border-r border-stone-200 bg-white">
        <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3">
          <span className="font-semibold tracking-tight">DocChat</span>
          <button onClick={onLogout} className="text-xs text-stone-500 hover:text-stone-800" title={user.email}>
            Sign out
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <DocumentList
            docs={docs}
            scope={scope}
            onScopeChange={setScope}
            onUpload={handleUpload}
            onDelete={handleDelete}
          />
          {notice && <p className="mx-4 mb-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">{notice}</p>}
          <div className="border-t border-stone-200 px-4 py-3">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Conversations</h2>
              <button onClick={() => void openConversation(undefined)} className="text-xs text-stone-600 hover:text-stone-900">
                + New
              </button>
            </div>
            {conversations.length === 0 && <p className="text-xs text-stone-400">No conversations yet.</p>}
            <ul className="space-y-0.5">
              {conversations.map((c) => (
                <li key={c.id} className="group flex items-center">
                  <button
                    onClick={() => void openConversation(c.id)}
                    className={`flex-1 truncate rounded px-2 py-1 text-left text-sm ${c.id === activeId ? "bg-stone-100 font-medium" : "hover:bg-stone-50"}`}
                  >
                    {c.title}
                  </button>
                  <button
                    onClick={() => void handleDeleteConversation(c.id)}
                    className="invisible px-1 text-xs text-stone-400 hover:text-red-600 group-hover:visible"
                    aria-label="Delete conversation"
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <div className="truncate border-t border-stone-200 px-4 py-2 text-xs text-stone-400">{user.email}</div>
      </aside>
      <main className="min-w-0 flex-1">
        <Chat
          messages={messages}
          onAsk={handleAsk}
          readyCount={readyCount}
          scopeNames={docs.filter((d) => scope.includes(d.id)).map((d) => d.name)}
        />
      </main>
    </div>
  );
}
