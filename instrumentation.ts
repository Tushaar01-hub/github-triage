import { LangfuseSpanProcessor } from "@langfuse/otel";
import { LangfuseVercelAiSdkIntegration } from "@langfuse/vercel-ai-sdk";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { registerTelemetry } from "ai";
import { isLangfuseEnabled } from "./lib/metrics";

let sdk: NodeSDK | null = null;
let initialized = false;

/**
 * Scrub common secret formats (Bearer tokens, Gemini keys, GitHub PATs, Langfuse keys)
 * from span payloads as defense in depth so credentials never land in traces.
 */
function scrubSecrets(value: unknown): unknown {
  if (typeof value === "string") {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
      .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[REDACTED_GOOGLE_KEY]")
      .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g, "[REDACTED_GITHUB_TOKEN]")
      .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED_GITHUB_PAT]")
      .replace(/\b(?:pk|sk)-lf-[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_LANGFUSE_KEY]");
  }
  if (Array.isArray(value)) {
    return value.map(scrubSecrets);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = scrubSecrets(v);
    }
    return out;
  }
  return value;
}

/**
 * Start OpenTelemetry + Langfuse AI SDK integration once (idempotent).
 * Skips silently when LANGFUSE_PUBLIC_KEY or LANGFUSE_SECRET_KEY is missing.
 */
export function initTelemetry(): void {
  if (initialized || process.env.NEXT_RUNTIME === "edge") {
    return;
  }
  initialized = true;

  if (!isLangfuseEnabled()) {
    return;
  }

  const processor = new LangfuseSpanProcessor({
    // Export immediately in serverless environments; batch in local dev/CLI.
    exportMode: process.env.VERCEL ? "immediate" : "batched",
    mask: ({ data }) => scrubSecrets(data),
  });

  sdk = new NodeSDK({
    spanProcessors: [processor],
  });

  sdk.start();
  registerTelemetry(new LangfuseVercelAiSdkIntegration());
}

/**
 * Flush and shut down OpenTelemetry before short-lived CLI processes exit
 * so buffered Langfuse spans are not dropped.
 */
export async function shutdownTelemetry(): Promise<void> {
  if (!sdk) {
    return;
  }
  try {
    await sdk.shutdown();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[Telemetry] Shutdown flush warning: ${message}`);
  } finally {
    sdk = null;
  }
}

/**
 * Next.js App Router instrumentation hook called once at server startup.
 */
export async function register(): Promise<void> {
  initTelemetry();
}
