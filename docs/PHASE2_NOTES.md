# Phase 2 Notes — Structured Output, Guardrails & Approval-Gated Writes

Phase 2 turns the free-text output from Phase 1 into a validated, guarded triage report and a human-approved write pipeline—still with **no write tools exposed to the LLM**.

---

## Plain-Language Walkthrough of New Files

### 1. `lib/schemas.ts` (Data Contracts / DTOs)
- Defines three Zod schemas that work like Java DTOs with Bean Validation (`@Valid`):
  - **`TriageResultSchema`**: one issue's triage verdict (`issueNumber`, `category`, `priority`, `duplicateOf`, `reason` max 400 chars, `draftReply` max 800 chars, `suspicious`, `suspiciousReason`).
  - **`TriageReportSchema`**: wraps `{ results: TriageResult[] }`.
  - **`ProposedActionSchema`**: represents one concrete write action (`apply_label` or `post_comment`) waiting for human approval.
- Also exports TypeScript types (`TriageResult`, `TriageReport`, `ProposedAction`) inferred directly from those schemas so the types and runtime checks never drift apart.

### 2. `lib/guardrails.ts` (Pure Deterministic Safety Checks)
Contains zero LLM calls and zero network calls—just pure TypeScript functions:
- **`detectInjection(text)` / `detectInjectionMatches(text)`**: scans raw issue text with regex heuristics for prompt-injection phrases (like `"ignore previous instructions"`, `"you are now"`, `"system prompt"`, `"post ... on every issue"`).
- **`sanitizeDraftReply(text)`**: strips `@mentions` (so the bot can't accidentally ping strangers), raw URLs, markdown links (`[text](url)` -> `text`), and markdown images (`![alt](url)` -> `alt`), then trims to 800 chars.
- **`validateReport(report, { repoLabels, fetchedIssueNumbers })`**:
  - Ensures `category` matches a label that actually exists in the repository (otherwise replaces it with `"needs-human-review"`).
  - Ensures `duplicateOf` is an issue number the agent actually fetched (and not the issue's own number), preventing hallucinated links like `#99999`.
  - Enforces the `priority` enum and character limits.

### 3. `lib/triage.ts` (The Triage Pipeline)
`runTriage(owner, repo)` ties Phase 1 and Phase 2 together in three steps:
1. **Gather (Read-Only):** calls Phase 1's `runAgent(...)` and extracts the ground-truth `repoLabels`, `fetchedIssueNumbers`, and raw issue text directly from the tool results.
2. **Structure (`generateText` + `Output.object`):** converts the gathered findings into a JSON object matching `TriageReportSchema`. If the model violates the schema (`NoObjectGeneratedError`), it retries **once** with the validation error message.
3. **Guard:** runs `validateReport(...)` and then runs `detectInjectionMatches(...)` on the raw text of every issue, forcing `suspicious = true` whenever an injection pattern is detected.
- Errors (timeouts, HTTP 429 rate limits, schema validation failures, missing env vars) are mapped into `{ ok: false, error: { code, message } }` instead of throwing raw exceptions.

### 4. `lib/actions.ts` (Action Builder & Server-Side Gatekeeper)
- **`buildProposedActions(report, { repoLabels })`**: turns non-suspicious `TriageResult` items into `apply_label` actions (plus a `"duplicate"` label action if `duplicateOf` is set and that label exists in the repo) and `post_comment` actions for non-empty sanitized `draftReply` values. Suspicious issues produce **zero** proposed comments or labels.
- **`executeAction(action, targetRepo)`**: runs **server-side re-validation** right before touching GitHub:
  - `targetRepo` must exactly match `WRITE_ALLOWED_REPO` from the environment.
  - `GITHUB_TOKEN` must be set.
  - Calls GitHub to verify the issue exists, is not a pull request, and is `open`.
  - For `apply_label`, verifies the label exists in the repo on GitHub.
  - For `post_comment`, re-sanitizes the text, prepends `"Drafted by the triage agent, approved by a maintainer.\n\n"`, and checks total length `<= 1000` chars.
  - Returns `{ ok, detail }` without throwing.

### 5. `lib/github.ts` (Write Extensions)
Added `getIssueState`, `applyIssueLabel`, and `postIssueComment` on top of the shared `githubFetch` helper (which now supports `POST` + JSON bodies and requires `GITHUB_TOKEN` for writes).

### 6. `scripts/try-triage.ts` (Interactive Terminal Runner)
- Runs `runTriage(owner, repo)` for the CLI arg or `DEFAULT_REPO`.
- Prints the triage summary and numbered proposed actions.
- Uses Node's built-in `node:readline/promises` to ask `"Apply action N? (y/n)"` one by one and calls `executeAction(...)` only when you answer `y` or `yes`.
- Catches all failures cleanly so no raw stack trace is printed.
