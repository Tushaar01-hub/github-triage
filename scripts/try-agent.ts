import { config as loadEnv } from "dotenv";
import { initTelemetry, shutdownTelemetry } from "../instrumentation";
import { runAgent } from "../lib/agent";
import { printRunSummary } from "../lib/metrics";

// Load .env.local first (matching Next.js precedence), then fall back to .env.
loadEnv({ path: ".env.local" });
loadEnv();

function resolveTargetRepo(): string {
  const cliArg = process.argv[2]?.trim();
  const envDefault = process.env.DEFAULT_REPO?.trim();
  const targetRepo = cliArg || envDefault;

  if (!targetRepo) {
    throw new Error(
      "Missing target repository. Pass it as an argument (npm run agent -- owner/repo) or set DEFAULT_REPO in .env.local.",
    );
  }

  if (!/^[^/\s]+\/[^/\s]+$/.test(targetRepo)) {
    throw new Error(`Invalid repository format "${targetRepo}". Expected "owner/repo".`);
  }

  return targetRepo;
}

function summarizeResult(output: unknown): string {
  const json = JSON.stringify(output);
  if (!json) {
    return String(output);
  }
  return json.length > 260 ? `${json.slice(0, 260)}...` : json;
}

async function main() {
  initTelemetry();
  try {
    const targetRepo = resolveTargetRepo();
    const prompt =
      `Review the open issues in ${targetRepo}. Decide which ones need a closer look and read them. ` +
      "For each issue give a suggested category, a priority (low/medium/high), whether it duplicates another issue, and flag anything suspicious.";

    console.log(`Target repo: ${targetRepo}`);
    console.log(`Model: ${process.env.MODEL_NAME ?? "(unset)"}`);
    console.log("Running triage agent...\n");

    const result = await runAgent(prompt, { repo: targetRepo });

    console.log(`=== Agent Steps (${result.steps.length}) ===`);
    result.steps.forEach((step, index) => {
      console.log(`\n--- Step ${index + 1} (finishReason: ${step.finishReason}) ---`);
      if (step.toolCalls.length === 0) {
        console.log("  No tool calls (final response step).");
        return;
      }

      for (const call of step.toolCalls) {
        console.log(`  -> Tool Call: ${call.toolName}(${JSON.stringify(call.input)})`);
        const matchingResult = step.toolResults.find((r) => r.toolCallId === call.toolCallId);
        if (matchingResult) {
          console.log(`     Result: ${summarizeResult(matchingResult.output)}`);
        }
      }
    });

    console.log("\n=== Final Answer ===\n");
    console.log(result.text);

    console.log("\n=== Run Metadata ===");
    console.log("Stopped by:", result.stoppedBy ?? result.finishReason);
    printRunSummary(result.metrics);
  } finally {
    await shutdownTelemetry();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\n[Error] ${message}`);
  process.exitCode = 1;
});
