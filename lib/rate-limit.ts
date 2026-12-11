const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const MAX_RUNS_PER_WINDOW = 5;

// Best-effort in-memory sliding window per IP; resets on serverless cold starts
// and is not shared across multiple server instances.
const requestLog = new Map<string, number[]>();

export type RateLimitDecision =
  | { allowed: true; remaining: number }
  | { allowed: false; retryAfterSeconds: number };

export function extractClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) {
      return first;
    }
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  return realIp || "unknown";
}

export function checkTriageRateLimit(ip: string, nowMs = Date.now()): RateLimitDecision {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  const recent = (requestLog.get(ip) ?? []).filter((ts) => ts > cutoff);

  if (recent.length >= MAX_RUNS_PER_WINDOW) {
    requestLog.set(ip, recent);
    const oldest = recent[0] ?? nowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - nowMs) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  recent.push(nowMs);
  requestLog.set(ip, recent);
  return { allowed: true, remaining: MAX_RUNS_PER_WINDOW - recent.length };
}
