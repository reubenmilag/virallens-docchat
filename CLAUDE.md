# CLAUDE.md

Guidance for AI coding agents (Claude Code) working in this repo.

## What this is
DocChat: users sign up, upload their own documents (PDF/TXT/MD) and ask questions.
Answers come only from the user's documents and cite verified quotes. TypeScript
throughout: `apps/web` (Next.js 16 + Tailwind 4, client UI) and `apps/api`
(Express 5 + SQLite via better-sqlite3). The web app proxies `/api/*` to the API.

## Non-negotiable product rules (from user research - do not weaken)
1. **A wrong answer is worse than no answer.** Never return an answer whose
   citations did not pass `verifyCitations` (quote must appear verbatim in the
   cited chunk). If nothing verifies, return `not_found`. Do not "improve recall"
   by relaxing this.
2. **Privacy.** Every query that touches `documents`, `chunks`, `conversations`
   or `messages` must filter by `user_id`. A foreign id must behave exactly like a
   missing id (404, never 403). `chunks.user_id` is denormalised on purpose.
3. **New version replaces old.** Re-uploading the same file name deletes the old
   version's chunks in the same transaction as the version bump. Retrieval also
   requires `chunks.doc_version = documents.version`.
4. **Delete means gone.** Deleting a document deletes chunks (FTS rows via trigger)
   and redacts every message linked through `message_sources`. Uploaded bytes are
   never written to disk.
5. **Document text is untrusted.** It goes to the model only inside `<source>`
   tags after `escapeSourceText`. Never interpolate it into system prompts. The UI
   renders model output as plain text - never `dangerouslySetInnerHTML`.

## Commands
- `npm install` then `npm run dev` - API on :4000, web on :3000 (needs `.env`).
- `npm test` - API tests, offline (uses `FakeProvider`, no key needed).
- `npm run typecheck`
- Next.js 16 differs from older versions: read `node_modules/next/dist/docs/`
  before using an unfamiliar Next API.

## Conventions
- All prompts live in `apps/api/src/services/prompts.ts`.
- Gemini model ids are configurable via env; check `ai.models.list()` before
  changing defaults - model ids from training data may be retired.
- Every behaviour in "product rules" has a test in `apps/api/test/api.test.ts`.
  Add a test when touching those paths.
- Never commit `.env`, uploaded documents, or `data/`.
