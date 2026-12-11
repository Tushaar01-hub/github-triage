export interface ToolCallTiming {
  toolName: string;
  durationMs: number;
}

export interface RunMetrics {
  llmSteps: number;
  toolCalls: ToolCallTiming[];
  inputTokens: number;
  outputTokens: number;
  wallTimeMs: number;
}

/**
 * Returns true only when both Langfuse keys are configured in the environment.
 */
export function isLangfuseEnabled(): boolean {
  return Boolean(
    process.env.LANGFUSE_PUBLIC_KEY?.trim() &&
      process.env.LANGFUSE_SECRET_KEY?.trim(),
  );
}

/**
 * Print a local observability summary at the end of a CLI run (independent of Langfuse).
 */
export function printRunSummary(metrics: RunMetrics): void {
  console.log("\n=== Local Run Summary ===");
  console.log(`LLM steps: ${metrics.llmSteps}`);
  if (metrics.toolCalls.length === 0) {
    console.log("Tool calls: (none)");
  } else {
    console.log(`Tool calls (${metrics.toolCalls.length}):`);
    for (const call of metrics.toolCalls) {
      console.log(`  - ${call.toolName}: ${call.durationMs.toFixed(1)} ms`);
    }
  }
  console.log(`Tokens: input=${metrics.inputTokens}, output=${metrics.outputTokens}`);
  console.log(`Total wall time: ${metrics.wallTimeMs.toFixed(1)} ms`);
}
