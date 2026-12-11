# Architecture & Technical Decisions

This log records key engineering decisions for the GitHub Issue Triage Agent, along with alternatives considered and their trade-offs.

---

## 1. Least-Privilege Agent Design (Read-Only LLM + Deterministic Write Proposals)

- **Decision:** Keep the LLM strictly limited to read-only tools (`list_issues`, `get_issue_details`, `search_issues`, `list_repo_labels`). The LLM outputs structured `TriageResult` objects; plain TypeScript code (`buildProposedActions`) converts safe results into `ProposedAction` objects, a human approves each one, and server code (`executeAction`) performs the GitHub write.
- **Alternatives considered:**
  1. Giving the LLM `apply_label` and `post_comment` tools directly and relying on prompts ("ask before calling write tools") or SDK tool-approval hooks alone.
  2. Running writes automatically for "high-confidence" issues without human approval.
- **Trade-offs:**
  - *Pros:* Even if a prompt injection inside an issue hijacks the LLM's reasoning, the model literally has no write capability to invoke. Approval boundaries are simpler to test and reason about in plain TypeScript.
  - *Cons:* Slightly more code (a separate extraction + action-mapping step) and the LLM cannot dynamically compose multi-step write sequences on its own—an intentional limitation for safety.

---

## 2. Server-Side Re-Validation Before GitHub Writes

- **Decision:** In `executeAction`, re-validate every safety constraint on the server immediately before calling GitHub's write APIs: verify `targetRepo === WRITE_ALLOWED_REPO`, require `GITHUB_TOKEN`, re-check on GitHub that the target issue exists, is not a pull request, and is `open`, verify labels against live repository labels, re-sanitize comments, prepend the maintainer-approval prefix, and enforce `<= 1000` characters.
- **Alternatives considered:**
  1. Trusting the `ProposedAction` returned from `buildProposedActions` (or later from a frontend `POST` request) without re-checking GitHub state or `WRITE_ALLOWED_REPO`.
  2. Checking only on the client/CLI prompt side before sending the request.
- **Trade-offs:**
  - *Pros:* Protects against stale state (e.g., an issue closed between triage and approval), client-side tampering once Phase 4 adds a web UI, and accidental writes to third-party public repos during testing.
  - *Cons:* Adds two quick read calls (`getIssueState` and, for label actions, `listRepoLabels`) per approved write, increasing latency slightly.

---

## 3. Regex Prompt-Injection Detection as Defense in Depth

- **Decision:** Run deterministic regex heuristics (`detectInjection` / `detectInjectionMatches`) in pure TypeScript against the **raw** fetched issue text (title, body, comments) inside `runTriage`, forcing `suspicious = true` whenever matched—even if the LLM claimed `suspicious = false`. Suspicious issues never generate proposed comments or labels.
- **Alternatives considered:**
  1. Relying solely on the system prompt and `<untrusted_issue_content>` delimiters and letting the LLM decide `suspicious`.
  2. Calling a second "guardrail LLM" to classify whether an issue is an injection.
- **Trade-offs:**
  - *Pros:* Zero extra LLM latency or token cost, 100% deterministic and unit-testable, and cannot be talked out of flagging obvious attacks by the attacker's text.
  - *Cons:* Regex heuristics can produce occasional false positives (e.g., a legitimate security bug report discussing `"system prompt"`) and won't catch heavily obfuscated attacks on their own—which is why it works alongside delimiters and human approval rather than replacing them.

---

## 4. Structured Output via `generateText` + `Output.object` (with One Retry)

- **Decision:** Use `generateText` with `output: Output.object({ schema: TriageReportSchema })` (the official non-deprecated API in `ai@7.1.4`) in a dedicated step after `runAgent` finishes tool gathering, retrying **once** with the `NoObjectGeneratedError` validation message if schema parsing fails.
- **Alternatives considered:**
  1. `generateObject(...)` — marked `@deprecated` in `ai@7.1.4` (*"Use `generateText` with an `output` setting instead"*).
  2. Passing `output: Output.object(...)` inside the multi-step tool-calling `generateText` call itself.
  3. Asking the model for JSON in plain text and running `JSON.parse` + `TriageReportSchema.safeParse` manually.
- **Trade-offs:**
  - *Pros:* Avoids deprecated APIs, avoids mixing function-calling and JSON-schema response formats in a single provider call, delegates JSON schema generation and Zod validation to `ai@7.x`, and gives a clean retry boundary for malformed outputs.
  - *Cons:* Makes one extra LLM call per triage run (the extraction call after the tool-gathering loop), adding ~1–2 seconds and modest token usage.

---

## 5. Configurable Model Selection via `MODEL_NAME`

- **Decision:** Read the Gemini model identifier from `process.env.MODEL_NAME` (both in `lib/agent.ts` and `lib/triage.ts`) rather than hardcoding a model string in source code.
- **Alternatives considered:**
  1. Hardcoding a specific model string like `"gemini-2.5-flash"` across multiple files.
  2. Auto-routing different models per step at this stage.
- **Trade-offs:**
  - *Pros:* Lets us switch models across environments (e.g., a faster/cheaper free-tier model locally vs. a stronger model in production or when Google deprecates a preview tag) with a single `.env` change and zero code edits.
  - *Cons:* Requires `MODEL_NAME` to be documented in `.env.example` and checked at startup with a clear error message when unset.
