import { createHmac, timingSafeEqual } from "node:crypto";
import type { SignedProposedAction } from "./events";
import type { ProposedAction } from "./schemas";

const ACTION_TTL_MS = 30 * 60 * 1000;

/**
 * Deterministically serialize any JSON value with sorted object keys so server
 * signing and verification produce identical bytes regardless of key order.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const serialized = entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
  return `{${serialized.join(",")}}`;
}

function getSigningSecret(): string {
  const secret = process.env.ACTION_SIGNING_SECRET?.trim();
  if (!secret) {
    throw new Error(
      "ACTION_SIGNING_SECRET is not set. Add a random secret to .env.local to sign approved actions.",
    );
  }
  return secret;
}

function computeHmac(payload: { action: ProposedAction; repo: string; expiresAt: number }, secret: string): string {
  return createHmac("sha256", secret).update(canonicalJson(payload), "utf8").digest("hex");
}

/**
 * Sign a proposed action with HMAC-SHA256 over canonical JSON of { action, repo, expiresAt }.
 */
export function signProposedAction(
  action: ProposedAction,
  repo: string,
  nowMs = Date.now(),
): SignedProposedAction {
  const secret = getSigningSecret();
  const expiresAt = nowMs + ACTION_TTL_MS;
  const signature = computeHmac({ action, repo, expiresAt }, secret);
  return { action, signature, expiresAt };
}

export type VerifyActionResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

/**
 * Verify expiration and HMAC-SHA256 signature in constant time.
 */
export function verifySignedAction(params: {
  action: ProposedAction;
  repo: string;
  signature: string;
  expiresAt: number;
  nowMs?: number;
}): VerifyActionResult {
  let secret: string;
  try {
    secret = getSigningSecret();
  } catch (error) {
    return {
      ok: false,
      status: 500,
      error: error instanceof Error ? error.message : "Action signing secret is not configured.",
    };
  }

  const now = params.nowMs ?? Date.now();
  if (!Number.isFinite(params.expiresAt) || now > params.expiresAt) {
    return {
      ok: false,
      status: 400,
      error: "Approval token has expired. Please re-run triage.",
    };
  }

  const provided = params.signature.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) {
    return { ok: false, status: 403, error: "Invalid action signature." };
  }

  const expected = computeHmac(
    { action: params.action, repo: params.repo, expiresAt: params.expiresAt },
    secret,
  );
  const providedBuf = Buffer.from(provided, "hex");
  const expectedBuf = Buffer.from(expected, "hex");

  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, status: 403, error: "Action signature verification failed." };
  }

  return { ok: true };
}
