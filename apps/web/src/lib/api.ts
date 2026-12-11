export interface User {
  id: string;
  email: string;
}

export interface Doc {
  id: string;
  name: string;
  version: number;
  sizeBytes: number;
  status: "processing" | "ready" | "failed";
  error: string | null;
  pageCount: number | null;
  chunkCount: number;
  extraction: "ai-transcription" | "text-layer" | "mixed" | "plain-text" | null;
  createdAt: string;
  updatedAt: string;
}

export interface SourceRef {
  chunkId: string;
  documentId: string;
  documentName: string;
  docVersion: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
}

export interface Citation extends SourceRef {
  n: number;
  quote: string;
  outdated: boolean;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  status: "ok" | "not_found" | "redacted" | "error";
  content: string;
  citations: Citation[];
  related: SourceRef[];
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  created_at: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  const res = await fetch(`/api${path}`, { ...init, headers, credentials: "same-origin", cache: "no-store" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(body.error ?? `Request failed (${res.status})`, res.status);
  return body as T;
}

export const api = {
  me: () => call<{ user: User }>("/auth/me"),
  signup: (email: string, password: string) =>
    call<{ user: User }>("/auth/signup", { method: "POST", body: JSON.stringify({ email, password }) }),
  login: (email: string, password: string) =>
    call<{ user: User }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  logout: () => call<{ ok: true }>("/auth/logout", { method: "POST" }),

  documents: () => call<{ documents: Doc[] }>("/documents"),
  upload: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return call<{ document: Doc; replaced: boolean }>("/documents", { method: "POST", body: fd });
  },
  deleteDocument: (id: string) => call<{ ok: true }>(`/documents/${id}`, { method: "DELETE" }),

  conversations: () => call<{ conversations: Conversation[] }>("/conversations"),
  conversation: (id: string) =>
    call<{ conversation: Conversation; messages: Message[] }>(`/conversations/${id}`),
  deleteConversation: (id: string) => call<{ ok: true }>(`/conversations/${id}`, { method: "DELETE" }),
  ask: (question: string, conversationId?: string, documentIds?: string[]) =>
    call<{ conversationId: string; messages: Message[] }>("/chat", {
      method: "POST",
      body: JSON.stringify({ question, conversationId, documentIds: documentIds?.length ? documentIds : undefined }),
    }),
};

export function pagesLabel(r: { pageStart: number | null; pageEnd: number | null }): string | null {
  if (r.pageStart === null) return null;
  return r.pageStart === r.pageEnd ? `p. ${r.pageStart}` : `pp. ${r.pageStart}–${r.pageEnd}`;
}
