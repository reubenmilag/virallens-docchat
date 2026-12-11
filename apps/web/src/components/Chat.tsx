"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { pagesLabel, type Citation, type Message, type SourceRef } from "@/lib/api";

export function Chat({
  messages,
  onAsk,
  readyCount,
  scopeNames,
}: {
  messages: Message[];
  onAsk: (q: string) => Promise<void>;
  readyCount: number;
  scopeNames: string[];
}) {
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, pending]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const q = question.trim();
    if (!q || pending) return;
    setPending(q);
    setError(null);
    setQuestion("");
    try {
      await onAsk(q);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setQuestion(q);
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-6 py-8">
          {messages.length === 0 && !pending && <EmptyState readyCount={readyCount} />}
          {messages.map((m) =>
            m.role === "user" ? <UserBubble key={m.id} text={m.content} /> : <Answer key={m.id} m={m} />,
          )}
          {pending && (
            <>
              <UserBubble text={pending} />
              <p className="animate-pulse text-sm text-stone-500">Searching your documents…</p>
            </>
          )}
          <div ref={bottom} />
        </div>
      </div>
      <form onSubmit={submit} className="border-t border-stone-200 bg-white px-6 py-4">
        <div className="mx-auto max-w-3xl">
          {error && <p className="mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <div className="flex gap-2">
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              rows={1}
              maxLength={2000}
              placeholder={readyCount ? "Ask a question about your documents…" : "Upload a document to start"}
              disabled={!readyCount}
              className="flex-1 resize-none rounded-lg border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-500 disabled:bg-stone-50"
            />
            <button
              disabled={!question.trim() || !!pending || !readyCount}
              className="rounded-lg bg-stone-900 px-4 text-sm font-medium text-white hover:bg-stone-800 disabled:opacity-40"
            >
              Ask
            </button>
          </div>
          <p className="mt-1.5 text-[11px] text-stone-400">
            {scopeNames.length ? `Only searching: ${scopeNames.join(", ")}` : "Searching all your ready documents"} ·
            Answers come only from your documents and cite their sources.
          </p>
        </div>
      </form>
    </div>
  );
}

function EmptyState({ readyCount }: { readyCount: number }) {
  return (
    <div className="mt-16 text-center text-sm text-stone-500">
      <p className="text-base font-medium text-stone-700">
        {readyCount ? "Ask anything about your documents" : "Upload a document to get started"}
      </p>
      <p className="mx-auto mt-2 max-w-md">
        Every answer links to the exact passages it came from. If your documents don&apos;t contain the
        answer, DocChat says so instead of guessing.
      </p>
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-stone-900 px-4 py-2 text-sm text-white">
        {text}
      </p>
    </div>
  );
}

function Answer({ m }: { m: Message }) {
  const [active, setActive] = useState<number | null>(null);

  if (m.status === "redacted" || m.status === "error") {
    return <p className="text-sm italic text-stone-500">{m.content}</p>;
  }

  const outdated = m.citations.some((c) => c.outdated);

  return (
    <div className="space-y-3">
      {m.status === "not_found" ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p className="font-medium">Not found in your documents</p>
          <p className="mt-1 whitespace-pre-wrap">{m.content}</p>
        </div>
      ) : (
        <p className="whitespace-pre-wrap text-[15px] leading-relaxed">
          <WithMarkers text={m.content} citations={m.citations} idPrefix={m.id} onPick={setActive} />
        </p>
      )}

      {outdated && (
        <p className="rounded-md bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
          A document this answer used has since been replaced by a newer version. Ask again to get an
          answer from the current version.
        </p>
      )}

      {m.citations.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">Sources</p>
          {m.citations.map((c) => (
            <SourceCard key={c.n} id={`${m.id}-src-${c.n}`} c={c} highlighted={active === c.n} />
          ))}
        </div>
      )}

      {m.status === "not_found" && m.related.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">Closest passages (not verified)</p>
          {m.related.map((r) => (
            <p key={r.chunkId} className="text-xs text-stone-600">
              {refLabel(r)}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** Render [n] markers as clickable chips. The text is rendered as plain text, never as HTML. */
function WithMarkers({
  text,
  citations,
  idPrefix,
  onPick,
}: {
  text: string;
  citations: Citation[];
  idPrefix: string;
  onPick: (n: number) => void;
}) {
  const parts = text.split(/(\[\d+\])/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = /^\[(\d+)\]$/.exec(p);
        const n = m ? Number(m[1]) : null;
        if (n !== null && citations.some((c) => c.n === n)) {
          return (
            <button
              key={i}
              onClick={() => {
                onPick(n);
                document.getElementById(`${idPrefix}-src-${n}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
              }}
              className="mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded bg-stone-200 px-1 align-text-top text-[11px] font-semibold text-stone-700 hover:bg-stone-300"
            >
              {n}
            </button>
          );
        }
        return <Fragment key={i}>{p}</Fragment>;
      })}
    </>
  );
}

function SourceCard({ id, c, highlighted }: { id: string; c: Citation; highlighted: boolean }) {
  return (
    <div
      id={id}
      className={`rounded-lg border bg-white px-3 py-2 text-sm transition ${highlighted ? "border-stone-500 ring-2 ring-stone-200" : "border-stone-200"}`}
    >
      <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-stone-600">
        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded bg-stone-200 px-1 text-[11px] font-semibold text-stone-700">
          {c.n}
        </span>
        <span className="font-medium text-stone-800">{c.documentName}</span>
        <span>v{c.docVersion}</span>
        {pagesLabel(c) && <span>· {pagesLabel(c)}</span>}
        {c.heading && <span className="truncate">· {c.heading}</span>}
        {c.outdated && <span className="rounded bg-amber-100 px-1 text-amber-800">outdated version</span>}
      </p>
      <blockquote className="mt-1.5 border-l-2 border-stone-300 pl-2 text-[13px] text-stone-700">“{c.quote}”</blockquote>
    </div>
  );
}

function refLabel(r: SourceRef): string {
  return [r.documentName, `v${r.docVersion}`, pagesLabel(r), r.heading].filter(Boolean).join(" · ");
}
