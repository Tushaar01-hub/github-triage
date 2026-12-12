import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { config as loadEnv } from "dotenv";
import { initTelemetry, shutdownTelemetry } from "../instrumentation";
import type { DuplicateCandidate } from "../lib/duplicates";
import { buildProposedActions, executeAction } from "../lib/actions";
import { FALLBACK_CATEGORY, SAFE_ACKNOWLEDGEMENT_REPLY } from "../lib/guardrails";
import { printRunSummary } from "../lib/metrics";
import type { ProposedAction, TriageResult } from "../lib/schemas";
import { runTriage } from "../lib/triage";

// Load .env.local first (matching Next.js precedence), then fall back to .env.
loadEnv({ path: ".env.local" });
loadEnv();

function resolveRepo(): { owner: string; repo: string; slug: string } {
  const cliArg = process.argv[2]?.trim();
  const envDefault = process.env.DEFAULT_REPO?.trim();
  const slug = cliArg || envDefault;

  if (!slug) {
    throw new Error(
      "Missing target repository. Run: npm run triage -- owner/repo (or set DEFAULT_REPO in .env.local).",
    );
  }

  const match = /^([^/\s]+)\/([^/\s]+)$/.exec(slug);
  if (!match || !match[1] || !match[2]) {
    throw new Error(`Invalid repository format "${slug}". Expected "owner/repo".`);
  }

  return { owner: match[1], repo: match[2], slug };
}

function printSummary(
  results: TriageResult[],
  commentedIssueNumbers: number[],
  duplicateCandidates: DuplicateCandidate[],
): void {
  const commentedSet = new Set(commentedIssueNumbers);
  const candidatesLine =
    duplicateCandidates.length > 0
      ? duplicateCandidates.map((c) => `#${c.a} ~ #${c.b} (score ${c.score.toFixed(2)})`).join(", ")
      : "(none)";
  console.log(`\nDuplicate candidates: ${candidatesLine}`);
  console.log(`\n=== Triage Summary (${results.length} issues) ===`);
  if (results.length === 0) {
    console.log("No open issues were triaged.");
    return;
  }

  for (const item of results) {
    const needsReviewTag =
      item.category === FALLBACK_CATEGORY ? " [NEEDS HUMAN REVIEW]" : "";
    console.log(
      `\n#${item.issueNumber} | label: ${item.category}${needsReviewTag} | priority: ${item.priority}`,
    );
    if (item.duplicateOf !== null) {
      console.log(`  duplicateOf: #${item.duplicateOf}`);
    }
    if (item.suspicious) {
      console.log(`  [SUSPICIOUS]: ${item.suspiciousReason ?? "Flagged for human review"}`);
    }
    if (item.draftReply === SAFE_ACKNOWLEDGEMENT_REPLY) {
      console.log(
        "  [GUARDRAIL]: Commitment phrase detected in draftReply; replaced and marked needs-human-review.",
      );
    }
    if (commentedSet.has(item.issueNumber)) {
      console.log("  [ALREADY COMMENTED]: Agent marker present on GitHub; comment proposal skipped.");
    }
    console.log(`  reason: ${item.reason}`);
    if (item.draftReply) {
      console.log(`  draftReply: ${item.draftReply}`);
    }
  }
}

function formatActionLine(action: ProposedAction, index: number): string {
  if (action.type === "apply_label") {
    return `${index + 1}. [apply_label] #${action.issueNumber} -> "${action.label}" (${action.rationale})`;
  }
  const preview = action.body && action.body.length > 100 ? `${action.body.slice(0, 100)}...` : action.body ?? "";
  return `${index + 1}. [post_comment] #${action.issueNumber} -> "${preview}" (${action.rationale})`;
}

async function promptAndExecute(actions: ProposedAction[], targetRepo: string): Promise<void> {
  console.log(`\n=== Proposed Actions (${actions.length}) ===`);
  if (actions.length === 0) {
    console.log("No actions proposed.");
    return;
  }

  actions.forEach((action, index) => {
    console.log(`  ${formatActionLine(action, index)}`);
  });

  const allowedRepo = process.env.WRITE_ALLOWED_REPO?.trim();
  if (!allowedRepo || allowedRepo !== targetRepo) {
    console.log(
      `\nNote: WRITE_ALLOWED_REPO is "${allowedRepo || "(unset)"}". Approving an action for "${targetRepo}" will be safely blocked by server-side validation.`,
    );
  }

  console.log("");
  const rl = createInterface({ input, output });
  try {
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      if (!action) {
        continue;
      }

      const answer = await rl.question(`Apply action ${i + 1}? (y/n) `);
      const normalized = answer.trim().toLowerCase();

      if (normalized !== "y" && normalized !== "yes") {
        console.log(`  -> Skipped action ${i + 1} (${action.id}).`);
        continue;
      }

      const outcome = await executeAction(action, targetRepo);
      const statusTag = outcome.ok ? "[APPLIED]" : "[BLOCKED/FAILED]";
      console.log(`  -> ${statusTag} ${outcome.detail}`);
    }
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  initTelemetry();
  try {
    const { owner, repo, slug } = resolveRepo();

    const agentModel = process.env.MODEL_NAME?.trim() || "(unset)";
    const triageModel = process.env.TRIAGE_MODEL_NAME?.trim() || agentModel;
    console.log(`Target repo: ${slug}`);
    console.log(`Agent model: ${agentModel} | Triage model: ${triageModel}`);
    console.log("Running triage pipeline (read-only agent + structured output + guardrails)...");

    const triage = await runTriage(owner, repo);
    if (!triage.ok) {
      if ("aborted" in triage && triage.aborted) {
        console.error("\n[Triage Aborted] Run was cancelled.");
      } else {
        console.error(`\n[Triage Failed - ${triage.error.code}] ${triage.error.message}`);
      }
      process.exitCode = 1;
      return;
    }

    console.log(`Completed agent gathering in ${triage.stepsCount} step(s).`);
    printSummary(
      triage.report.results,
      triage.commentedIssueNumbers,
      triage.duplicateCandidates,
    );

    const proposedActions = buildProposedActions(triage.report, {
      repoLabels: triage.repoLabels,
      existingLabelsByIssue: triage.existingLabelsByIssue,
      commentedIssueNumbers: triage.commentedIssueNumbers,
    });
    await promptAndExecute(proposedActions, slug);
    printRunSummary(triage.metrics);
  } finally {
    await shutdownTelemetry();
  }
}

main().catch((error) => {
  // Never dump a raw stack trace to the terminal.
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\n[Error] ${message}`);
  process.exitCode = 1;
});
