# Phase 4 Notes — Web UI, NDJSON Streaming & Signed Approvals

Phase 4 adds a single-page Next.js + Tailwind CSS web UI on top of the Phase 1–3 triage pipeline, keeping all prompts, guardrails, and GitHub credentials on the server.

---

## Plain-Language Walkthrough: One "Approve" Click (UI → GitHub)

1. **During triage (`POST /api/triage`):**
   - The browser sends only `{ owner, repo }`.
   - After the read-only agent gathers issues/labels, structures the `TriageReport`, and runs guardrails (`lib/guardrails.ts`), the server checks whether `owner/repo === WRITE_ALLOWED_REPO`.
   - If it matches, `buildProposedActions` creates `ProposedAction` items and `signProposedAction` (`lib/signing.ts`) signs each one with `HMAC-SHA256(ACTION_SIGNING_SECRET, canonicalJson({ action, repo, expiresAt }))` valid for 30 minutes.
   - The server streams `{ type: "proposed_actions", actions, writeEnabled: true }` as an NDJSON line. The UI keeps these signed objects in React state only (`useReducer`).

2. **User clicks "Approve" in `components/ProposedActions.tsx`:**
   - `TriageDashboard` immediately flips that specific action's UI state from `pending` to `applying` (disabling its buttons so you can't double-submit).
   - The browser sends `POST /api/actions/execute` with `{ action, signature, expiresAt }`.

3. **Server verification (`app/api/actions/execute/route.ts`):**
   - Validates the JSON body shape with Zod (`ProposedActionSchema`, `signature`, `expiresAt`).
   - Checks that `WRITE_ALLOWED_REPO` is configured on the server.
   - Calls `verifySignedAction`: checks `Date.now() <= expiresAt` and verifies the `HMAC-SHA256` signature in constant time (`crypto.timingSafeEqual`). Any tampering or expiration is rejected with `400`/`403` before touching GitHub.

4. **Server-side GitHub re-validation & write (`lib/actions.ts` → `lib/github.ts`):**
   - `executeAction(action, allowedRepo)` re-checks on GitHub in real time:
     - `GITHUB_TOKEN` is present.
     - The target issue still exists, is not a pull request, and is `open`.
     - For `apply_label`: the label actually exists in the repository's live label list.
     - For `post_comment`: paginates through the issue's comments to confirm `"Drafted by the triage agent, approved by a maintainer."` is not already posted, re-sanitizes the reply, prepends the maintainer prefix, and checks total length `<= 1000` chars.
   - Only after all checks pass does `lib/github.ts` send the `POST` request to GitHub's REST API and return `{ ok: true, detail }`.

5. **UI updates:**
   - On `{ ok: true }`, the card flips to `Applied` (green badge) and displays `detail`.
   - On failure (`{ ok: false }`), the card flips to `Failed`, shows the server's `detail` message, and offers a `Retry` button for that action.

---

## Phase 4 File Overview

- **`lib/events.ts`**: Zod discriminated union `TriageEventSchema` shared by `/api/triage` and `TriageDashboard`.
- **`lib/signing.ts`**: Deterministic `canonicalJson`, HMAC-SHA256 signing, and constant-time verification.
- **`lib/rate-limit.ts`**: In-memory 5-runs/10-minutes per-IP guard (resets on cold starts).
- **`app/api/triage/route.ts`**: Validates input, enforces rate limit, combines `request.signal` with LLM timeout so Stop cancels cleanly, and streams NDJSON events.
- **`app/api/actions/execute/route.ts`**: Verifies signed approval tokens and delegates to `executeAction`.
- **`components/TriageDashboard.tsx`**, **`AgentTimeline.tsx`**, **`TriageResults.tsx`**, **`ProposedActions.tsx`**: Tailwind UI rendering all untrusted issue text strictly as plain text.
