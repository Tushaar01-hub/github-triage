# GitHub Issue Triage Agent

A full-stack AI agent that triages open GitHub issues using read-only investigation tools, deterministic guardrails, and human-approved writes.

- **Live Demo:** [`<LIVE_DEPLOYMENT_URL>`](https://github-triage-seven.vercel.app/)
- **Demo Video (2–5 min):** `<DEMO_VIDEO_URL>`

---

## What It Does

1. **Enter a repository** (`owner/repo`) in the web UI (prefilled from `NEXT_PUBLIC_DEFAULT_REPO`) and click **Run triage** (or **Stop** mid-run to cancel in-flight LLM calls).
2. **Watch the agent work live** via a streamed execution timeline showing phases (`gathering` → `structuring` → `validating`), each tool call, its arguments, latency, and summary.
3. **Review structured triage cards** for each open issue (capped at 10 per web run): suggested label, priority (`low` / `medium` / `high`), `duplicateOf` link, rationale, draft reply, and any prompt-injection warning banner.
4. **Approve or Reject proposed actions one by one** (`apply_label` or `post_comment`). Approved actions are sent with an HMAC-SHA256 signature to the server, re-validated live against GitHub, and written only when the target matches `WRITE_ALLOWED_REPO`.
5. **External public repositories run in read-only mode:** full triage and cards still work, while write proposals are suppressed on the server and replaced by a read-only notice in the UI.

---

## Architecture

```mermaid
flowchart TD
    UI["Browser UI (TriageDashboard)"] -->|"POST {owner, repo}"| TriageAPI["/api/triage (NDJSON Stream + IP Rate Limit)"]
    TriageAPI -->|"runTriage()"| Agent["Read-Only Agent Loop (runAgent, max 8 steps)"]
    Agent -->|"Timed read tools"| GitHub["GitHub REST API"]
    Agent -->|"Tool snapshots"| Dupes["Jaccard Duplicate Pre-Filter"]
    Dupes -->|"Structured extraction"| Output["generateText + Output.object (TriageReport)"]
    Output -->|"validateReport + detectInjectionMatches"| Guarded["Guarded TriageReport"]
    Guarded -->|"Repo == WRITE_ALLOWED_REPO"| Sign["buildProposedActions + HMAC-SHA256 Sign"]
    Sign -->|"NDJSON stream"| UI
    UI -->|"Click Approve {action, signature, expiresAt}"| ExecAPI["/api/actions/execute"]
    ExecAPI -->|"verifySignedAction + executeAction"| GitHub
    MCPClient["External MCP Client / mcp:check"] -->|"Bearer MCP_API_KEY"| MCP["/api/mcp (Stateless HTTP MCP, Read Tools Only)"]
    MCP --> GitHub
    TriageAPI -.->|"OpenTelemetry (if LANGFUSE_* set)"| Langfuse["Langfuse Traces"]
```

- **Next.js UI (`app/page.tsx`, `components/*`):** Single-page App Router interface using React `useReducer` state only (no browser storage). All untrusted issue text is rendered strictly as plain JSX text (no `dangerouslySetInnerHTML` or markdown rendering).
- **NDJSON Streaming API (`app/api/triage/route.ts`, `lib/events.ts`):** Validates `owner`/`repo` (`^[A-Za-z0-9_.-]{1,100}$`), enforces an in-memory per-IP rate limit, combines `request.signal` with LLM timeouts via `AbortSignal.any`, and streams Zod-validated `TriageEvent` lines.
- **Agent Loop with Read-Only Tools (`lib/agent.ts`, `lib/tools.ts`):** Gives the LLM only 4 read tools (`list_issues`, `get_issue_details`, `search_issues`, `list_repo_labels`) wrapped with per-call timing, capped at `stepCountIs(8)`.
- **Duplicate Candidates (`lib/duplicates.ts`):** Computes token-set Jaccard similarity over gathered titles/bodies (`score >= 0.2`, max 3 candidates per issue) as a deterministic safety net alongside `search_issues`.
- **Structured Output (`lib/triage.ts`):** Uses `ai@7.1.4`'s `generateText` + `Output.object({ schema: TriageReportSchema })` at `temperature: 0` (with optional `TRIAGE_MODEL_NAME`), retrying once with validation error feedback if `NoObjectGeneratedError` occurs.
- **Guardrails (`lib/guardrails.ts`):** Enforces real repository labels (falling back to `"needs-human-review"`), checks `duplicateOf` against fetched issue numbers, breaks mutual-duplicate cycles, strips `@mentions`/URLs/markdown links while normalizing `issue 4` → `#4`, rejects commitment phrases (`"we have confirmed"`, `"will be fixed"`, etc.), and runs regex prompt-injection detection on raw issue text.
- **Signed Approvals (`lib/signing.ts`, `lib/actions.ts`, `app/api/actions/execute/route.ts`):** Signs each proposed action with HMAC-SHA256 (`ACTION_SIGNING_SECRET`, 30-min TTL) over canonical JSON of `{ action, repo, expiresAt }`. Before writing, `executeAction` re-verifies `WRITE_ALLOWED_REPO`, live open issue state, live repo labels, comment length `<= 1000`, and paginated comment marker idempotency.
- **MCP Server (`app/api/mcp/route.ts`):** Exposes the 4 read-only tools (never write tools) over stateless Streamable HTTP via `mcp-handler`, gated by `Authorization: Bearer <MCP_API_KEY>`.
- **Observability (`instrumentation.ts`, `lib/metrics.ts`):** Registers OpenTelemetry `NodeSDK` + `LangfuseSpanProcessor` (with credential masking) + `LangfuseVercelAiSdkIntegration` via `registerTelemetry` when `LANGFUSE_*` vars are set, alongside local step/tool-latency/token/wall-time summaries in CLI runs and UI `done` events.

---

## Tech Stack

- **Framework & UI:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4
- **LLM & Agent SDK:** Vercel AI SDK v7 (`ai@7.1.4`), `@ai-sdk/google`, Zod v4
- **MCP:** `mcp-handler`, `@modelcontextprotocol/sdk`
- **Observability:** `@langfuse/otel`, `@langfuse/vercel-ai-sdk`, `@opentelemetry/sdk-node`
- **External API:** GitHub REST API via native `fetch`

---

## Setup

### 1. Clone and install

```bash
git clone <YOUR_PUBLIC_REPO_URL>
cd GithubTriage_Agent
npm install
```

### 2. Configure environment variables

Copy `.env.example` to `.env.local` and fill in your values:

| Variable | Required | Purpose |
| :--- | :--- | :--- |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Yes | Google AI Studio / Gemini API key |
| `MODEL_NAME` | Yes | Gemini model ID for the tool-calling loop (e.g. `gemini-2.5-flash`) |
| `TRIAGE_MODEL_NAME` | No | Optional override for the final structured-output/drafting step (defaults to `MODEL_NAME`) |
| `GITHUB_TOKEN` | Yes (for writes) | GitHub PAT; optional for low-volume public reads, required for `apply_label` / `post_comment` |
| `DEFAULT_REPO` | CLI fallback | Default `owner/repo` for `npm run agent`, `npm run triage`, and `npm run mcp:check` |
| `WRITE_ALLOWED_REPO` | Yes (for writes) | Single `owner/repo` where approved writes are permitted (e.g. `Tushaar01-hub/github-triage`) |
| `ACTION_SIGNING_SECRET` | Yes (for web approvals) | Secret key for HMAC-SHA256 signing of proposed web actions |
| `NEXT_PUBLIC_DEFAULT_REPO` | No | Prefills the repository input field in the web UI |
| `MCP_API_KEY` | Yes (for `/api/mcp`) | Bearer token required by `/api/mcp` and `scripts/mcp-check.ts` |
| `LANGFUSE_PUBLIC_KEY` | No | Langfuse public key; omit to run without Langfuse tracing |
| `LANGFUSE_SECRET_KEY` | No | Langfuse secret key; omit to run without Langfuse tracing |
| `LANGFUSE_BASE_URL` | No | Langfuse endpoint (e.g. `https://cloud.langfuse.com` or `https://us.cloud.langfuse.com`) |

### 3. Run locally

```bash
# Start Next.js web app (http://localhost:3000)
npm run dev

# CLI: read-only agent exploration
npm run agent -- Tushaar01-hub/github-triage

# CLI: full triage + guardrails + interactive y/n write approvals
npm run triage -- Tushaar01-hub/github-triage

# Verify HTTP MCP server (while npm run dev is running)
npm run mcp:check -- Tushaar01-hub/github-triage

# Production build check
npm run build
```

*(Note: on Windows networks behind a local/corporate root CA, set `$env:NODE_OPTIONS = "--use-system-ca"` before running Node/npm commands if `fetch` reports `UNABLE_TO_VERIFY_LEAF_SIGNATURE`.)*

### 4. Deploy to Vercel

1. Push the repository to GitHub (`.env.local` and `.env` are gitignored).
2. Import the project in **Vercel** (`Framework Preset: Next.js`).
3. Add the environment variables from `.env.example` in **Project Settings → Environment Variables** (be sure to set `ACTION_SIGNING_SECRET`, `WRITE_ALLOWED_REPO`, and `NEXT_PUBLIC_DEFAULT_REPO`).
4. Deploy. `/api/triage` configures `runtime = "nodejs"` and `maxDuration = 60`, and `/api/mcp` runs statelessly without Redis (`disableSse: true`).

---

## How to Test the Live App

1. **Test the sandbox repo (`Tushaar01-hub/github-triage`):**
   - The repo input is prefilled with `Tushaar01-hub/github-triage`. Click **Run triage**.
   - Watch the live timeline steps, inspect the resulting cards (including the prompt-injection flag on the test injection issue and duplicate detection), and click **Approve** or **Reject** on any proposed action.
2. **Test a fresh write end-to-end:**
   - Open a new issue on `https://github.com/Tushaar01-hub/github-triage/issues/new` (for example, a bug report missing reproduction steps or environment details so the agent proposes both a label and a clarifying comment).
   - Run triage again, approve the proposed label/comment, and verify both appear on the GitHub issue.
   - Run triage a second time: the idempotency marker (`"Drafted by the triage agent, approved by a maintainer."`) and existing-label check ensure those already-applied actions are not proposed again.
3. **Test read-only mode on any other public repo:**
   - Enter another public repository (e.g. `vercel/next.js`) and click **Run triage**.
   - Triage cards render normally, while **Proposed Actions** displays **Read-only mode** because the repo does not match `WRITE_ALLOWED_REPO`.
4. **Rate limits & quotas:**
   - `/api/triage` allows `5` runs per `10` minutes per IP (excess requests return a retryable `RATE_LIMIT` event).
   - Free-tier Gemini API keys and unauthenticated/PAT GitHub limits can trigger temporary `429` or `403` rate-limit errors under heavy testing.

---

## Key Technical Decisions

Full records live in [DECISIONS.md](DECISIONS.md) (and phase walkthroughs in `docs/`):

| Decision | Alternatives Considered | Trade-off |
| :--- | :--- | :--- |
| **Least-privilege read-only LLM + deterministic action builder** | Exposing write tools directly to the LLM; auto-applying high-confidence writes | Prompt injection cannot trigger writes directly, at the cost of a two-step extraction + action-mapping pipeline |
| **Server-side re-validation before writes** | Trusting client/proposed payloads without live GitHub re-checks | Prevents stale writes and client tampering, adding 1–2 lightweight GitHub read calls per approved action |
| **Regex prompt-injection & commitment checks in code** | Relying solely on system prompts or a second guardrail LLM | Zero extra cost/latency and deterministic enforcement, with potential occasional keyword false positives |
| **`generateText` + `Output.object` (with 1 retry)** | Deprecated `generateObject`; mixing tools + JSON schema in one call; raw `JSON.parse` | Non-deprecated `ai@7` API with a clean retry boundary, at the cost of one extra LLM call per run |
| **Jaccard duplicate pre-filter + LLM verification** | Relying only on `search_issues`; adding an embeddings pipeline | Zero extra API cost and catches overlapping bugs reliably, though lexical overlap can miss pure synonyms |
| **Custom NDJSON stream vs. `useChat`** | AI SDK `useChat` chat UI; blocking single JSON response | Matches a structured pipeline (phases, timeline, cards, signed approvals) cleanly, requiring a small custom stream reader |
| **Server-owned prompts (`{ owner, repo }` input only)** | Letting the browser pass custom prompts or messages | Prevents turning the app into an open prompt proxy, while limiting user-defined prompt customization |
| **HMAC-SHA256 stateless signed actions (30-min TTL)** | Storing pending actions in Redis/DB; trusting unsigned client payloads | Fully stateless on Vercel serverless without a database, assuming `ACTION_SIGNING_SECRET` stays private |
| **Read-only mode for non-allowed repos** | Failing with `403` on third-party repos; asking users for their PAT | Safe live demo on any public repo; real writes are scoped to `WRITE_ALLOWED_REPO` |
| **Stateless HTTP MCP (`/api/mcp`) + Bearer auth** | `stdio` MCP server; unauthenticated `/api/mcp`; exposing write tools | Runs on Vercel serverless and prevents anonymous abuse, while omitting server-initiated SSE pushes |
| **Langfuse via OpenTelemetry (`ai@7` `registerTelemetry`) + local metrics** | Deprecated `experimental_telemetry`; Langfuse-only without console summary | Non-deprecated tracing that degrades cleanly when keys are absent, though traces capture issue text |
| **Configurable `MODEL_NAME` & `TRIAGE_MODEL_NAME`** | Hardcoding a single model string | Easy model switching and cost/quality routing via `.env`, requiring startup env checks |
| **In-memory IP rate limit (5 runs / 10 min)** | Redis/Upstash rate limiter; no rate limit | Zero extra infrastructure, at the cost of resetting on serverless cold starts |

---

## Known Limitations

- **LLM judgments vary between runs:** Even with `temperature: 0` on extraction, the multi-step tool-calling loop and smaller models can occasionally assign different priorities or miss edge-case duplicates across runs.
- **Free-tier quotas:** Running repeated triages against large repos can hit Gemini free-tier TPM/RPM limits (`429`) or GitHub API rate limits.
- **In-memory rate limit resets on cold starts:** `lib/rate-limit.ts` stores sliding-window timestamps in process memory, so limits reset on server restarts/cold starts and are not shared across multiple serverless instances.
- **Issue text appears in Langfuse traces:** When `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are set, AI SDK telemetry sends prompt and tool inputs/outputs (including fetched GitHub issue titles, bodies, and comments) to Langfuse; API keys/tokens are excluded and scrubbed by `mask`.
- **No automated eval suite:** There are currently no automated unit tests or quality evals wired to `npm test`.
- **No cross-session memory or persistence:** Triage runs are stateless; refreshing the browser clears the React state (`useReducer`).
- **Triage Limit** Each run triages the 10 most recent open issues; there's no pagination, so large backlogs would need batching.

---

## How I Used AI Tools
I used Antigravity to generate most of the code, working phase by phase. I decided the architecture and safety design (read-only LLM tools, human approval, validation), and reviewed each run's output. Three things I had to fix:
- the generated code proposed labels that issues already had, so I had it skip them
- draft replies claimed things like "we have confirmed the issue", so I limited replies to thanking, asking for info, or pointing to a duplicate, and added a code check for commitment phrases
- the model never called the search tool, so it missed a duplicate pair, and I changed the design so code finds similar-text candidates and the model judges them.
