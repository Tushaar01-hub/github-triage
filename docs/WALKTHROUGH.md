# End-to-End Code Walkthrough (For Java / Spring Boot Developers)

This walkthrough traces **one full triage run** from clicking **Run triage** in the browser to clicking **Approve** and writing a label or comment to GitHub. Every file name, function name, and code line below matches the actual codebase.

---

## Part 1: One Triage Run, Step by Step

### 1. Browser Click — `components/TriageDashboard.tsx` → `startTriage`
- **What it does & why:** Validates that the text box matches `owner/repo` using `parseRepoInput`, creates a fresh `AbortController` so the **Stop** button can cancel the HTTP request mid-flight, and `POST`s `{ owner, repo }` to `/api/triage`. Notice the browser never sends a prompt, system message, or model name—just like a React client calling a thin backend REST controller while the server owns all business logic.
- **Line that matters most:**
  ```ts
  const response = await fetch("/api/triage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(parsedRepo), signal: controller.signal });
  ```

### 2. Streaming API Endpoint — `app/api/triage/route.ts` → `POST`
- **What it does & why:** Validates `{ owner, repo }` with Zod (`^[A-Za-z0-9_.-]{1,100}$`) and enforces the in-memory per-IP rate limit (`5` runs per `10` minutes) before opening an NDJSON `ReadableStream` (`Content-Type: application/x-ndjson`). Wiring `request.signal` into `onAbort` and `runTriage` ensures that pressing **Stop** or `Ctrl+C` closes the stream quietly and stops further LLM calls instead of burning tokens in the background.
- **Line that matters most:**
  ```ts
  const triage = await runTriage(owner, repo, { abortSignal: request.signal, maxIssues: MAX_WEB_ISSUES, onEvent: send });
  ```

### 3. Pipeline Orchestrator — `lib/triage.ts` → `runTriage`
- **What it does & why:** Acts as the main Spring-style `@Service` coordinator for a run: emits `"gathering"`, calls the tool-using agent (`runAgent`), extracts ground-truth labels/titles/issue numbers from the tool outputs, computes duplicate candidates, runs `"structuring"` (`generateValidatedReport`), and finishes with `"validating"` (guardrails + idempotency marker checks). Any thrown error is caught and mapped by `classifyError` into a friendly `{ code, message, retryable }` object instead of leaking stack traces.
- **Line that matters most:**
  ```ts
  const agentResult = await runAgent(gatherPrompt, { repo: targetRepo, ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}), ...(options.maxIssues !== undefined ? { maxIssues: options.maxIssues } : {}), ... });
  ```

### 4. Agent Loop & Timed Tools — `lib/agent.ts` → `runAgent` & `lib/tools.ts` → `createTimedTriageTools` / `withTiming`
- **What it does & why:** `runAgent` calls `generateText` with only the 4 read-only tools (`list_issues`, `get_issue_details`, `search_issues`, `list_repo_labels`), a hard 8-step cap (`stepCountIs(8)`), and a combined abort/timeout signal (`AbortSignal.any`). Inside `lib/tools.ts`, `withTiming` wraps each tool's `execute` function to measure latency in milliseconds, cap `list_issues` to `10` issues on web runs, wrap untrusted issue text in `<untrusted_issue_content>` tags, and fire live `tool_call` / `tool_result` events back to the stream.
- **Lines that matter most:**
  ```ts
  // lib/agent.ts
  stopWhen: stepCountIs(MAX_AGENT_STEPS), abortSignal,
  ```
  ```ts
  // lib/tools.ts
  const result = await fn(effectiveArgs);
  ```

### 5. Deterministic Duplicate Candidates — `lib/duplicates.ts` → `findDuplicateCandidates`
- **What it does & why:** Runs in plain TypeScript right after `runAgent` finishes because a smaller LLM can forget to call `search_issues` across every pair of issues. It lowercases titles/bodies, strips markdown and punctuation, removes stopwords, and computes token-set Jaccard similarity (`|A ∩ B| / |A ∪ B|`), returning up to `3` pairs per issue with `score >= 0.2`.
- **Line that matters most:**
  ```ts
  const score = jaccardSimilarity(left.tokens, right.tokens);
  ```

### 6. Structured Output Extraction — `lib/triage.ts` → `generateValidatedReport`
- **What it does & why:** Uses `ai@7.1.4`'s non-deprecated `generateText` + `Output.object({ schema: TriageReportSchema })` at `temperature: 0` (with optional `TRIAGE_MODEL_NAME`) to convert gathered notes, raw tool data, and similarity candidates into typed JSON matching `TriageReportSchema`. If the model violates the Zod schema (`NoObjectGeneratedError`), it retries **once** while feeding the exact validation error message back to the model.
- **Line that matters most:**
  ```ts
  output: Output.object({ schema: TriageReportSchema, name: "TriageReport", description: "Structured triage results for open GitHub issues." }),
  ```

### 7. Deterministic Guardrails — `lib/guardrails.ts` → `validateReport` & `lib/triage.ts` → `detectInjectionMatches`
- **What it does & why:** Never trusts the LLM's JSON blindly. `validateReport` verifies every `category` against real `repoLabels` (falling back to `"needs-human-review"`), checks `duplicateOf` against `fetchedIssueNumbers`, breaks mutual-duplicate cycles, strips `@mentions`/URLs/markdown links while normalizing `issue 4` → `#4` (`sanitizeDraftReply`), and replaces replies containing unauthorized promises (`detectCommitmentPhrases`). Then `runTriage` runs `detectInjectionMatches` on the **raw** issue text in code and forces `suspicious = true` if prompt-injection phrases match.
- **Line that matters most:**
  ```ts
  if (detectCommitmentPhrases(draftReply).length > 0) { draftReply = SAFE_ACKNOWLEDGEMENT_REPLY; category = FALLBACK_CATEGORY; }
  ```

### 8. Proposed Actions & HMAC Signing — `lib/actions.ts` → `buildProposedActions` & `lib/signing.ts` → `signProposedAction`
- **What it does & why:** `buildProposedActions` converts non-suspicious triage results into concrete `apply_label` (skipping labels the issue already has and deduplicating pairs) and `post_comment` actions (only if no comment already carries `AGENT_COMMENT_MARKER` and `replyAddsValue` is true—never proposing thank-you-only comments). Back in `app/api/triage/route.ts`, if `repoSlug === WRITE_ALLOWED_REPO`, `signProposedAction` signs `{ action, repo, expiresAt }` with HMAC-SHA256 using `ACTION_SIGNING_SECRET` (30-minute TTL); otherwise `actions: []` and `writeEnabled: false` are sent.
- **Line that matters most:**
  ```ts
  const signature = computeHmac({ action, repo, expiresAt }, secret);
  ```

### 9. UI Stream Parsing & Rendering — `components/TriageDashboard.tsx` → `processNdjsonLine` / `dashboardReducer`, `TriageResults`, `ProposedActions`
- **What it does & why:** Reads chunks from `response.body.getReader()` with `TextDecoder`, buffers partial lines across chunks, validates every line with `TriageEventSchema.safeParse`, and updates React `useReducer` state live (no `localStorage`). `TriageResults` renders all untrusted issue text strictly as plain JSX text (never `dangerouslySetInnerHTML`), while `ProposedActions` displays each signed action with individual **Approve** and **Reject** buttons (or a read-only banner when `writeEnabled` is `false`).
- **Line that matters most:**
  ```ts
  const validated = TriageEventSchema.safeParse(parsedJson);
  ```

### 10. Approve Click — `components/TriageDashboard.tsx` → `handleApprove`
- **What it does & why:** Marks that single action's status as `"applying"` so it cannot be double-clicked, and `POST`s `{ action, signature, expiresAt }` to `/api/actions/execute`. Depending on the server's JSON `{ ok, detail }`, the reducer transitions the card to `"applied"` or `"failed"` (offering a per-action **Retry** button on failure).
- **Line that matters most:**
  ```ts
  const response = await fetch("/api/actions/execute", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: signed.action, signature: signed.signature, expiresAt: signed.expiresAt }) });
  ```

### 11. Signature & Expiry Gate — `app/api/actions/execute/route.ts` → `POST` (`verifySignedAction`)
- **What it does & why:** Validates the request body against `ProposedActionSchema`, checks that `WRITE_ALLOWED_REPO` is configured, and calls `verifySignedAction` (`lib/signing.ts`) to confirm the 30-minute token hasn't expired (`400`) and matches the server's HMAC-SHA256 signature via `crypto.timingSafeEqual` (`403`). Only an untampered, unexpired token minted by the server reaches `executeAction`.
- **Line that matters most:**
  ```ts
  const verification = verifySignedAction({ action: parsed.data.action, repo: allowedRepo, signature: parsed.data.signature, expiresAt: parsed.data.expiresAt });
  ```

### 12. Server-Side Re-Validation & GitHub Write — `lib/actions.ts` → `executeAction` → `lib/github.ts` (`applyIssueLabel` / `postIssueComment`)
- **What it does & why:** Even after signature verification, `executeAction` re-validates live state on GitHub before mutating anything: confirms `repoSlug === WRITE_ALLOWED_REPO`, checks `GITHUB_TOKEN`, verifies via `getIssueState` that the issue exists, is not a PR, and is still `open`, verifies labels against live `listRepoLabels`, and for comments paginates comments via `issueHasCommentMarker` to refuse duplicates, prepends `"Drafted by the triage agent, approved by a maintainer.\n\n"`, and checks length `<= 1000`. Only then do `applyIssueLabel` or `postIssueComment` send a `POST` to GitHub's REST API via `githubFetch`.
- **Line that matters most:**
  ```ts
  const alreadyHasMarker = await issueHasCommentMarker(parsedRepo.owner, parsedRepo.repo, parsedAction.data.issueNumber, AGENT_COMMENT_MARKER);
  ```

---

## Part 2: 8 Interview Questions & Short Answers

1. **Why didn't you give the LLM `apply_label` and `post_comment` tools directly?**
   Least privilege: issue titles, bodies, and comments are untrusted input from strangers. Because the LLM literally has no write tools in `lib/tools.ts`, even a successful prompt injection cannot mutate a repository; writes are generated deterministically in `buildProposedActions` and executed only after explicit human approval.

2. **How do you stop prompt injection inside a malicious GitHub issue?**
   Four layers (defense in depth): (a) `get_issue_details` strips embedded delimiter tags and wraps all issue/comment text inside `<untrusted_issue_content>...</untrusted_issue_content>`; (b) the system prompt forbids following instructions inside those tags; (c) `detectInjectionMatches` runs deterministic regex rules on the raw fetched text in code and forces `suspicious = true`; and (d) suspicious issues never generate proposed actions, plus the UI renders all issue text strictly as plain JSX text (no markdown/HTML rendering).

3. **Why stream a custom NDJSON endpoint instead of using Vercel AI SDK's `useChat`?**
   This app is a one-shot structured pipeline (`gathering` → `structuring` → `validating` → `results` → `proposed_actions` → `done`), not a multi-turn chat thread. A Zod-validated `TriageEvent` NDJSON stream gives typed tool timelines, structured cards, and signed approval payloads cleanly without fighting chat-message abstractions.

4. **How do you prevent someone from tampering with an Approve request in DevTools?**
   `signProposedAction` computes an `HMAC-SHA256` signature over canonical JSON of `{ action, repo, expiresAt }` using `ACTION_SIGNING_SECRET` with a 30-minute TTL, and `/api/actions/execute` verifies it with `timingSafeEqual`. Then `executeAction` re-checks `WRITE_ALLOWED_REPO`, live open issue state, live repo labels, and comment idempotency against GitHub before writing.

5. **Why separate `runAgent` (tool gathering) from `generateValidatedReport` (structured output), and why `Output.object` instead of `generateObject`?**
   In `ai@7.1.4`, `generateObject` is marked `@deprecated` in favor of `generateText` with `output: Output.object(...)`. Separating tool gathering from structured extraction avoids mixing function-calling and JSON-schema response formatting in the same Gemini call, lets us pass `temperature: 0` and optional `TRIAGE_MODEL_NAME`, and gives a clean retry boundary if `NoObjectGeneratedError` occurs.

6. **Why add `findDuplicateCandidates` in code if the agent already has `search_issues`?**
   Smaller models sometimes skip `search_issues` when titles look straightforward, missing near-duplicates (e.g., `"without a title"` vs `"empty title"`). Computing token-set Jaccard similarity in `lib/duplicates.ts` adds zero LLM/API cost as a deterministic safety net while still letting the LLM filter out false positives, and `validateReport` breaks any mutual-duplicate cycles.

7. **How do you prevent runaway loops, timeouts, and duplicate comments?**
   `runAgent` enforces `stopWhen: stepCountIs(8)` and combines `request.signal` with `AbortSignal.timeout` via `AbortSignal.any` so clicking **Stop** aborts in-flight LLM calls. For comment idempotency, every posted comment starts with `AGENT_COMMENT_MARKER` (`"Drafted by the triage agent, approved by a maintainer."`), checked both when building proposals (`runTriage` / `buildProposedActions`) and server-side with pagination (`issueHasCommentMarker`) inside `executeAction`.

8. **How is observability implemented, and what happens if Langfuse isn't configured?**
   `instrumentation.ts` starts OpenTelemetry `NodeSDK` with `LangfuseSpanProcessor` (with secret masking via `mask`) and calls `registerTelemetry(new LangfuseVercelAiSdkIntegration())` using `ai@7`'s non-deprecated `telemetry` option (`functionId: "triage-agent"`), flushing via `shutdownTelemetry()` before CLI exit. If `LANGFUSE_PUBLIC_KEY` or `LANGFUSE_SECRET_KEY` is missing, `initTelemetry()` skips tracing cleanly while `lib/metrics.ts` still records and prints local steps, per-tool latency, tokens, and wall time.

---

## Part 3: Three Small Hands-On Changes to Practice

1. **Tune duplicate candidate sensitivity (`lib/duplicates.ts`)**
   - **What to change:** Adjust `DUPLICATE_SIMILARITY_THRESHOLD` (currently `0.2`) or add domain-specific stopwords to `STOPWORDS` (for example `"bug"`, `"error"`, or `"api"` if noisy generic words create false-positive pairs).
   - **Test:** Run `npm run triage -- Tushaar01-hub/github-triage` and watch how the `Duplicate candidates:` line changes.

2. **Change the web rate limit or issue cap (`lib/rate-limit.ts` or `app/api/triage/route.ts`)**
   - **What to change:** In `lib/rate-limit.ts`, change `MAX_RUNS_PER_WINDOW` (`5`) or `RATE_LIMIT_WINDOW_MS` (`10 * 60 * 1000`); or in `app/api/triage/route.ts`, change `MAX_WEB_ISSUES` (`10`) to `5` for faster live demos.
   - **Test:** Temporarily set `MAX_RUNS_PER_WINDOW = 1`, hit **Run triage** twice in the UI, and verify the retryable `RATE_LIMIT` error banner with its **Retry** button appears.

3. **Add a priority filter toggle in the results UI (`components/TriageResults.tsx`)**
   - **What to change:** Add `useState<"all" | "high" | "medium" | "low">("all")` at the top of `TriageResults`, render 4 filter buttons next to `Triage Results ({results.length})`, and filter `results` before `.map(...)`.
   - **Test:** Run `.\node_modules\.bin\tsc.cmd --noEmit` and `npm run dev`, run triage on a repo, and toggle between `All` and `High`.
