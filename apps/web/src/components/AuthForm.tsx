"use client";

import { useState } from "react";
import { api, type User } from "@/lib/api";

export function AuthForm({ onAuthed }: { onAuthed: (u: User) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = mode === "signup" ? await api.signup(email, password) : await api.login(email, password);
      onAuthed(r.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-semibold tracking-tight">DocChat</h1>
        <p className="mt-1 text-sm text-stone-600">
          Ask questions about your own documents. Every answer shows where it came from — and if
          your documents don&apos;t say, it tells you so.
        </p>
        <form onSubmit={submit} className="mt-6 space-y-3 rounded-xl border border-stone-200 bg-white p-5 shadow-sm">
          <div className="flex gap-1 rounded-lg bg-stone-100 p-1 text-sm">
            {(["signup", "login"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m);
                  setError(null);
                }}
                className={`flex-1 rounded-md py-1.5 ${mode === m ? "bg-white font-medium shadow-sm" : "text-stone-600"}`}
              >
                {m === "signup" ? "Create account" : "Sign in"}
              </button>
            ))}
          </div>
          <label className="block text-sm">
            <span className="text-stone-700">Email</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 outline-none focus:border-stone-500"
            />
          </label>
          <label className="block text-sm">
            <span className="text-stone-700">Password</span>
            <input
              type="password"
              required
              minLength={8}
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 outline-none focus:border-stone-500"
            />
            {mode === "signup" && <span className="mt-1 block text-xs text-stone-500">At least 8 characters.</span>}
          </label>
          {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <button
            disabled={busy}
            className="w-full rounded-md bg-stone-900 py-2 text-sm font-medium text-white hover:bg-stone-800 disabled:opacity-50"
          >
            {busy ? "Please wait…" : mode === "signup" ? "Create account" : "Sign in"}
          </button>
        </form>
        <p className="mt-4 text-xs text-stone-500">
          Your documents are visible only to your account. Deleting a document removes it, its index,
          and any answers that used it.
        </p>
      </div>
    </main>
  );
}
