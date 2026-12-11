"use client";

import { useRef, useState } from "react";
import type { Doc } from "@/lib/api";

const EXTRACTION_LABEL: Record<string, string> = {
  "ai-transcription": "AI-read (tables kept)",
  "text-layer": "text layer only",
  mixed: "partly AI-read",
  "plain-text": "plain text",
};

export function DocumentList({
  docs,
  scope,
  onScopeChange,
  onUpload,
  onDelete,
}: {
  docs: Doc[];
  scope: string[];
  onScopeChange: (ids: string[]) => void;
  onUpload: (files: FileList) => Promise<void>;
  onDelete: (doc: Doc) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    try {
      await onUpload(files);
    } finally {
      setUploading(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="px-4 py-3">
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500">Documents</h2>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void upload(e.dataTransfer.files);
        }}
        onClick={() => input.current?.click()}
        className={`cursor-pointer rounded-lg border border-dashed px-3 py-4 text-center text-xs transition ${dragging ? "border-stone-500 bg-stone-100" : "border-stone-300 hover:bg-stone-50"}`}
      >
        <p className="font-medium text-stone-700">{uploading ? "Uploading…" : "Drop files or click to upload"}</p>
        <p className="mt-0.5 text-stone-500">PDF, TXT or Markdown · max 25 MB</p>
        <p className="mt-0.5 text-stone-400">Same file name = new version</p>
        <input
          ref={input}
          type="file"
          multiple
          accept=".pdf,.txt,.md,.markdown,application/pdf,text/plain,text/markdown"
          className="hidden"
          onChange={(e) => void upload(e.target.files)}
        />
      </div>

      {docs.length > 0 && (
        <p className="mt-3 text-[11px] text-stone-500">
          {scope.length ? `Asking ${scope.length} selected document${scope.length > 1 ? "s" : ""}` : "Asking all documents"}
          {scope.length > 0 && (
            <button onClick={() => onScopeChange([])} className="ml-2 underline">
              clear
            </button>
          )}
        </p>
      )}

      <ul className="mt-2 space-y-1.5">
        {docs.map((d) => (
          <li key={d.id} className="group rounded-md border border-stone-200 px-2.5 py-2">
            <div className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                disabled={d.status !== "ready"}
                checked={scope.includes(d.id)}
                onChange={(e) =>
                  onScopeChange(e.target.checked ? [...scope, d.id] : scope.filter((x) => x !== d.id))
                }
                aria-label={`Only ask ${d.name}`}
                title="Only ask selected documents"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium" title={d.name}>
                  {d.name}
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-stone-500">
                  <StatusBadge status={d.status} />
                  <span>v{d.version}</span>
                  {d.pageCount != null && <span>· {d.pageCount} pages</span>}
                  {d.status === "ready" && d.extraction && <span>· {EXTRACTION_LABEL[d.extraction]}</span>}
                </p>
                {d.status === "failed" && d.error && <p className="mt-1 text-[11px] text-red-600">{d.error}</p>}
                {(d.extraction === "text-layer" || d.extraction === "mixed") && d.status === "ready" && (
                  <p className="mt-1 text-[11px] text-amber-700">
                    Some pages couldn't be read by AI, so tables there may have lost their layout - answers from those tables are less reliable.
                  </p>
                )}
              </div>
              <button
                onClick={() => onDelete(d)}
                className="text-xs text-stone-400 hover:text-red-600"
                aria-label={`Delete ${d.name}`}
                title="Delete"
              >
                ✕
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function StatusBadge({ status }: { status: Doc["status"] }) {
  const style =
    status === "ready"
      ? "bg-emerald-50 text-emerald-700"
      : status === "processing"
        ? "bg-sky-50 text-sky-700"
        : "bg-red-50 text-red-700";
  const label = status === "processing" ? "processing…" : status;
  return <span className={`rounded px-1.5 py-px ${style}`}>{label}</span>;
}
