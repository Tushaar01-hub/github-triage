import { z } from "zod";
import { executeAction } from "../../../../lib/actions";
import { ProposedActionSchema } from "../../../../lib/schemas";
import { verifySignedAction } from "../../../../lib/signing";

export const runtime = "nodejs";

const ExecuteRequestSchema = z.object({
  action: ProposedActionSchema,
  signature: z.string().min(1),
  expiresAt: z.number().int().positive(),
  repo: z.string().trim().min(1).optional(),
});

export async function POST(request: Request): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json(
      { ok: false, detail: "Request body must be valid JSON." },
      { status: 400 },
    );
  }

  const parsed = ExecuteRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      { ok: false, detail: "Invalid action execution payload." },
      { status: 400 },
    );
  }

  const allowedRepo = process.env.WRITE_ALLOWED_REPO?.trim();
  if (!allowedRepo) {
    return Response.json(
      { ok: false, detail: "Write blocked: WRITE_ALLOWED_REPO is not configured on the server." },
      { status: 403 },
    );
  }

  if (parsed.data.repo && parsed.data.repo !== allowedRepo) {
    return Response.json(
      { ok: false, detail: `Write blocked: repository "${parsed.data.repo}" is not allowed.` },
      { status: 403 },
    );
  }

  const verification = verifySignedAction({
    action: parsed.data.action,
    repo: allowedRepo,
    signature: parsed.data.signature,
    expiresAt: parsed.data.expiresAt,
  });

  if (!verification.ok) {
    return Response.json(
      { ok: false, detail: verification.error },
      { status: verification.status },
    );
  }

  const outcome = await executeAction(parsed.data.action, allowedRepo);
  return Response.json(outcome, { status: outcome.ok ? 200 : 422 });
}
