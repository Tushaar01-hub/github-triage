import { randomUUID } from "node:crypto";
import { z } from "zod";
import { buildProposedActions } from "../../../lib/actions";
import type { SignedProposedAction, TriageEvent } from "../../../lib/events";
import { checkTriageRateLimit, extractClientIp } from "../../../lib/rate-limit";
import { signProposedAction } from "../../../lib/signing";
import { runTriage } from "../../../lib/triage";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_WEB_ISSUES = 10;
const REPO_SEGMENT_REGEX = /^[A-Za-z0-9_.-]{1,100}$/;

const TriageRequestSchema = z.object({
  owner: z
    .string()
    .trim()
    .regex(REPO_SEGMENT_REGEX, "Owner must be 1-100 characters of letters, numbers, _, ., or -."),
  repo: z
    .string()
    .trim()
    .regex(REPO_SEGMENT_REGEX, "Repo must be 1-100 characters of letters, numbers, _, ., or -."),
});

const NDJSON_HEADERS = {
  "Content-Type": "application/x-ndjson; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
};

function encodeEvent(encoder: TextEncoder, event: TriageEvent): Uint8Array {
  return encoder.encode(`${JSON.stringify(event)}\n`);
}

function ndjsonErrorResponse(
  status: number,
  error: { code: string; message: string; retryable: boolean },
): Response {
  const event: TriageEvent = { type: "error", ...error };
  return new Response(`${JSON.stringify(event)}\n`, {
    status,
    headers: NDJSON_HEADERS,
  });
}

export async function POST(request: Request): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return ndjsonErrorResponse(400, {
      code: "INVALID_INPUT",
      message: "Request body must be valid JSON containing { owner, repo }.",
      retryable: false,
    });
  }

  const parsed = TriageRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? "Invalid owner or repo.";
    return ndjsonErrorResponse(400, {
      code: "INVALID_INPUT",
      message: firstIssue,
      retryable: false,
    });
  }

  const clientIp = extractClientIp(request);
  const rateLimit = checkTriageRateLimit(clientIp);
  if (!rateLimit.allowed) {
    return ndjsonErrorResponse(429, {
      code: "RATE_LIMIT",
      message: `Too many triage runs from your IP. Please try again in ~${rateLimit.retryAfterSeconds}s.`,
      retryable: true,
    });
  }

  const { owner, repo } = parsed.data;
  const repoSlug = `${owner}/${repo}`;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;

      const closeQuietly = () => {
        if (closed) {
          return;
        }
        closed = true;
        try {
          controller.close();
        } catch {
          // Stream may already be closed/errored on client abort.
        }
      };

      const send = (event: TriageEvent) => {
        if (closed || request.signal.aborted) {
          return;
        }
        try {
          controller.enqueue(encodeEvent(encoder, event));
        } catch {
          closed = true;
        }
      };

      const onAbort = () => closeQuietly();
      request.signal.addEventListener("abort", onAbort, { once: true });

      try {
        send({ type: "run_started", runId: randomUUID() });

        const triage = await runTriage(owner, repo, {
          abortSignal: request.signal,
          maxIssues: MAX_WEB_ISSUES,
          onEvent: send,
        });

        if (request.signal.aborted || (!triage.ok && "aborted" in triage && triage.aborted)) {
          closeQuietly();
          return;
        }

        if (!triage.ok) {
          send({
            type: "error",
            code: triage.error.code,
            message: triage.error.message,
            retryable: triage.error.retryable,
          });
          closeQuietly();
          return;
        }

        send({
          type: "results",
          results: triage.report.results,
          issueTitles: triage.issueTitlesByNumber,
        });

        const allowedRepo = process.env.WRITE_ALLOWED_REPO?.trim();
        const writeEnabled = Boolean(allowedRepo && repoSlug === allowedRepo);

        if (writeEnabled) {
          const proposed = buildProposedActions(triage.report, {
            repoLabels: triage.repoLabels,
            existingLabelsByIssue: triage.existingLabelsByIssue,
            commentedIssueNumbers: triage.commentedIssueNumbers,
          });

          let signedActions: SignedProposedAction[];
          try {
            signedActions = proposed.map((action) => signProposedAction(action, repoSlug));
          } catch (signingError) {
            const msg =
              signingError instanceof Error
                ? signingError.message
                : "Server action signing configuration error.";
            send({
              type: "error",
              code: "CONFIG",
              message: msg,
              retryable: false,
            });
            closeQuietly();
            return;
          }

          send({
            type: "proposed_actions",
            actions: signedActions,
            writeEnabled: true,
          });
        } else {
          // Never send write actions for repos other than WRITE_ALLOWED_REPO.
          send({
            type: "proposed_actions",
            actions: [],
            writeEnabled: false,
          });
        }

        send({ type: "done", metrics: triage.metrics });
        closeQuietly();
      } catch (unexpectedError) {
        if (!request.signal.aborted) {
          const message =
            unexpectedError instanceof Error
              ? unexpectedError.message
              : "Unexpected server error during triage.";
          send({
            type: "error",
            code: "LLM_ERROR",
            message,
            retryable: true,
          });
        }
        closeQuietly();
      } finally {
        request.signal.removeEventListener("abort", onAbort);
      }
    },
  });

  return new Response(stream, { headers: NDJSON_HEADERS });
}
