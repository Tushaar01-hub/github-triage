import { z } from "zod";
import { ProposedActionSchema, TriageResultSchema } from "./schemas";

export const RunMetricsSchema = z.object({
  llmSteps: z.number().int().nonnegative(),
  toolCalls: z.array(
    z.object({
      toolName: z.string(),
      durationMs: z.number().nonnegative(),
    }),
  ),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  wallTimeMs: z.number().nonnegative(),
});

export const SignedProposedActionSchema = z.object({
  action: ProposedActionSchema,
  signature: z.string().min(1),
  expiresAt: z.number().int().positive(),
});

export const TriagePhaseNameSchema = z.enum(["gathering", "structuring", "validating"]);

/**
 * Shared NDJSON event contract streamed from POST /api/triage to the browser.
 * Both server and client validate lines against this discriminated union.
 */
export const TriageEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("run_started"),
    runId: z.string(),
  }),
  z.object({
    type: z.literal("phase"),
    name: TriagePhaseNameSchema,
  }),
  z.object({
    type: z.literal("tool_call"),
    id: z.string(),
    name: z.string(),
    args: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal("tool_result"),
    id: z.string(),
    name: z.string(),
    durationMs: z.number().nonnegative(),
    summary: z.string(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal("results"),
    results: z.array(TriageResultSchema),
    issueTitles: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    type: z.literal("proposed_actions"),
    actions: z.array(SignedProposedActionSchema),
    writeEnabled: z.boolean(),
  }),
  z.object({
    type: z.literal("error"),
    code: z.string(),
    message: z.string(),
    retryable: z.boolean(),
  }),
  z.object({
    type: z.literal("done"),
    metrics: RunMetricsSchema,
  }),
]);

export type SignedProposedAction = z.infer<typeof SignedProposedActionSchema>;
export type TriagePhaseName = z.infer<typeof TriagePhaseNameSchema>;
export type TriageEvent = z.infer<typeof TriageEventSchema>;
