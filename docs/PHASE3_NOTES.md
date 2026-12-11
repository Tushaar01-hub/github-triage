# Phase 3 Notes — MCP Server, Local Metrics & Langfuse Observability

Phase 3 adds two capabilities on top of the Phase 2 pipeline:
1. Exposing the four read-only tools as an authenticated **HTTP MCP server** (`/api/mcp`).
2. Tracking execution metrics both **locally in the terminal** and **remotely in Langfuse** via OpenTelemetry.

---

## Plain-Language Walkthrough of New & Updated Files

### 1. `lib/tools.ts` (Shared Tool Core + Per-Call Timing)
- **`readToolSpecs`** holds the single source of truth for `list_issues`, `get_issue_details`, `search_issues`, and `list_repo_labels` (descriptions, Zod schemas, and execution logic).
- **`createTimedTriageTools(timings)`** wraps each tool's `execute` function with `performance.now()` so every tool call records its exact wall-clock duration in milliseconds without altering `/api/mcp` or duplicating tool code.

### 2. `app/api/mcp/route.ts` (HTTP MCP Endpoint)
- Exposes the 4 read-only tools at `/api/mcp` using `createMcpHandler` (`basePath: "/api"`, `disableSse: true`) so it runs statelessly on Next.js / Vercel serverless functions.
- Never exposes write tools (`apply_label`, `post_comment`)—enforcing least privilege.
- Checks `Authorization: Bearer <MCP_API_KEY>` using constant-time SHA-256 comparison (`timingSafeEqual`) and returns `401` if missing, invalid, or unconfigured.

### 3. `scripts/mcp-check.ts` (MCP Client Verification)
- Connects to the running Next.js server (`http://localhost:3000/api/mcp` by default) via `@modelcontextprotocol/sdk`'s `Client` and `StreamableHTTPClientTransport` with the Bearer token.
- Lists registered MCP tools and invokes `list_repo_labels` against `owner/repo` to prove the endpoint works end-to-end.

### 4. `lib/metrics.ts` (Local Run Summary)
- Independent of Langfuse (zero network or external dependencies).
- Defines `RunMetrics` (`llmSteps`, `toolCalls` with `durationMs`, `inputTokens`, `outputTokens`, `wallTimeMs`) and `printRunSummary(metrics)`, printed at the end of both `npm run agent` and `npm run triage`.
- Also exports `isLangfuseEnabled()` so `lib/agent.ts` and `lib/triage.ts` check for `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` without importing OpenTelemetry into route bundles.

### 5. `instrumentation.ts` (OpenTelemetry + Langfuse Setup)
- Uses the official **`ai@7`** telemetry API: starts OpenTelemetry `NodeSDK` with `LangfuseSpanProcessor` and calls `registerTelemetry(new LangfuseVercelAiSdkIntegration())` once.
- **Next.js:** Next.js automatically invokes `export async function register()` at server startup.
- **CLI scripts:** `scripts/try-agent.ts` and `scripts/try-triage.ts` call `initTelemetry()` after loading `.env.local` and `await shutdownTelemetry()` in a `finally` block so buffered spans flush before the Node process exits.
- **Graceful fallback:** If `LANGFUSE_PUBLIC_KEY` or `LANGFUSE_SECRET_KEY` is missing, `initTelemetry()` exits cleanly and everything runs normally without tracing.

---

## Privacy & Security Note on Traces

- **API keys are never recorded:** `telemetry` only sends `functionId: "triage-agent"` and `runtimeContext: { repo, stage }`, and `LangfuseSpanProcessor`'s `mask` function redacts Bearer tokens, Gemini keys, GitHub PATs, and Langfuse keys if they ever appear in span payloads.
- **Issue text appears in traces:** Because AI SDK telemetry records model inputs and tool outputs by default, **GitHub issue titles, bodies, and comments fetched during triage will appear in Langfuse traces**. Only enable Langfuse keys when tracing public repositories or repositories whose issue content is safe to send to your Langfuse workspace.
