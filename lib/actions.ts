import {
  applyIssueLabel,
  getIssueState,
  issueHasCommentMarker,
  listRepoLabels,
  postIssueComment,
} from "./github.js";
import { FALLBACK_CATEGORY, replyAddsValue, sanitizeDraftReply } from "./guardrails.js";
import {
  ProposedActionSchema,
  type ProposedAction,
  type TriageReport,
} from "./schemas.js";

export const AGENT_COMMENT_MARKER =
  "Drafted by the triage agent, approved by a maintainer.";
export const APPROVED_COMMENT_PREFIX = `${AGENT_COMMENT_MARKER}\n\n`;
const MAX_GITHUB_COMMENT_LENGTH = 1000;

export interface BuildActionsOptions {
  repoLabels?: string[];
  existingLabelsByIssue?: Record<number, string[]>;
  commentedIssueNumbers?: Set<number> | number[];
}

export interface ActionExecutionOutcome {
  ok: boolean;
  detail: string;
}

/**
 * Deterministically convert a validated TriageReport into human-approval-gated ProposedActions.
 * Suspicious issues never get a comment proposal and are skipped for automated actions.
 */
export function buildProposedActions(
  report: TriageReport,
  options: BuildActionsOptions = {},
): ProposedAction[] {
  const actions: ProposedAction[] = [];

  // Build case-insensitive lookup if the caller provided ground-truth repository labels.
  const labelLookup = new Map<string, string>();
  if (options.repoLabels) {
    for (const label of options.repoLabels) {
      labelLookup.set(label.trim().toLowerCase(), label.trim());
    }
  }

  // Track (issueNumber + label) pairs and commented issues to avoid duplicate proposals.
  const proposedLabelKeys = new Set<string>();
  const proposedCommentIssues = new Set<number>();
  const alreadyCommentedSet =
    options.commentedIssueNumbers instanceof Set
      ? options.commentedIssueNumbers
      : new Set(options.commentedIssueNumbers ?? []);

  for (const item of report.results) {
    if (item.suspicious) {
      // Never propose automated writes or comments for issues flagged as suspicious.
      continue;
    }

    const existingForIssue = new Set(
      (options.existingLabelsByIssue?.[item.issueNumber] ?? []).map((l) => l.trim().toLowerCase()),
    );

    const tryPushLabelAction = (labelName: string, rationale: string): void => {
      const normalized = labelName.toLowerCase();
      const dedupeKey = `${item.issueNumber}:${normalized}`;
      if (existingForIssue.has(normalized) || proposedLabelKeys.has(dedupeKey)) {
        return;
      }
      proposedLabelKeys.add(dedupeKey);
      actions.push({
        id: `issue-${item.issueNumber}-label-${normalized.replace(/[^a-z0-9-]+/g, "-")}`,
        type: "apply_label",
        issueNumber: item.issueNumber,
        label: labelName,
        rationale,
      });
    };

    // 1. Primary category label (only if valid, not the fallback sentinel, and not already on the issue).
    const trimmedCategory = item.category.trim();
    const validCategory =
      trimmedCategory && trimmedCategory !== FALLBACK_CATEGORY
        ? labelLookup.size > 0
          ? labelLookup.get(trimmedCategory.toLowerCase())
          : trimmedCategory
        : undefined;

    if (validCategory) {
      tryPushLabelAction(
        validCategory,
        item.reason || `Classify #${item.issueNumber} as ${validCategory}.`,
      );
    }

    // 2. Also propose 'duplicate' label when duplicateOf is set and the repo has a 'duplicate' label.
    const duplicateLabel = labelLookup.get("duplicate");
    if (item.duplicateOf !== null && duplicateLabel) {
      tryPushLabelAction(
        duplicateLabel,
        `Mark #${item.issueNumber} as a possible duplicate of #${item.duplicateOf}.`,
      );
    }

    // 3. Proposed maintainer comment: only when no marker comment exists yet AND the reply adds value.
    const sanitizedReply = sanitizeDraftReply(item.draftReply);
    if (
      !alreadyCommentedSet.has(item.issueNumber) &&
      !proposedCommentIssues.has(item.issueNumber) &&
      sanitizedReply.length > 0 &&
      replyAddsValue(sanitizedReply, { duplicateOf: item.duplicateOf })
    ) {
      proposedCommentIssues.add(item.issueNumber);
      actions.push({
        id: `issue-${item.issueNumber}-comment`,
        type: "post_comment",
        issueNumber: item.issueNumber,
        body: sanitizedReply,
        rationale: item.duplicateOf
          ? `Post sanitized triage reply noting possible duplicate #${item.duplicateOf}.`
          : `Post sanitized triage reply requesting missing info (${item.category}, ${item.priority} priority).`,
      });
    }
  }

  return actions;
}

function parseRepoSlug(repoSlug: string): { owner: string; repo: string } | null {
  const match = /^([^/\s]+)\/([^/\s]+)$/.exec(repoSlug.trim());
  if (!match || !match[1] || !match[2]) {
    return null;
  }
  return { owner: match[1], repo: match[2] };
}

/**
 * Re-validate every security and data invariant SERVER-SIDE right before writing to GitHub.
 * Always returns { ok, detail } instead of throwing.
 */
export async function executeAction(
  action: ProposedAction,
  targetRepo?: string,
): Promise<ActionExecutionOutcome> {
  try {
    const parsedAction = ProposedActionSchema.safeParse(action);
    if (!parsedAction.success) {
      return { ok: false, detail: "Invalid action payload." };
    }

    const allowedRepo = process.env.WRITE_ALLOWED_REPO?.trim();
    if (!allowedRepo) {
      return {
        ok: false,
        detail: "Write blocked: WRITE_ALLOWED_REPO is not configured in environment.",
      };
    }

    const repoSlug = (targetRepo ?? process.env.DEFAULT_REPO ?? "").trim();
    if (!repoSlug) {
      return { ok: false, detail: "Write blocked: target repository is not specified." };
    }

    if (repoSlug !== allowedRepo) {
      return {
        ok: false,
        detail: `Write blocked: target repo "${repoSlug}" does not match WRITE_ALLOWED_REPO ("${allowedRepo}").`,
      };
    }

    const parsedRepo = parseRepoSlug(repoSlug);
    if (!parsedRepo) {
      return { ok: false, detail: `Invalid repository format "${repoSlug}".` };
    }

    if (!process.env.GITHUB_TOKEN?.trim()) {
      return { ok: false, detail: "Write blocked: GITHUB_TOKEN is not set." };
    }

    // Confirm on GitHub that the issue still exists, is not a PR, and is currently open.
    const issueState = await getIssueState(
      parsedRepo.owner,
      parsedRepo.repo,
      parsedAction.data.issueNumber,
    );
    if (issueState.isPullRequest) {
      return {
        ok: false,
        detail: `Write blocked: #${parsedAction.data.issueNumber} is a pull request, not an issue.`,
      };
    }
    if (issueState.state !== "open") {
      return {
        ok: false,
        detail: `Write blocked: #${parsedAction.data.issueNumber} is "${issueState.state}", not open.`,
      };
    }

    if (parsedAction.data.type === "apply_label") {
      const requestedLabel = parsedAction.data.label?.trim();
      if (!requestedLabel) {
        return { ok: false, detail: "Write blocked: label is missing on apply_label action." };
      }

      // Fetch live repo labels to guarantee the label actually exists before posting.
      const repoLabels = await listRepoLabels(parsedRepo.owner, parsedRepo.repo);
      const exactLabel = repoLabels.find(
        (l) => l.name.toLowerCase() === requestedLabel.toLowerCase(),
      );
      if (!exactLabel) {
        return {
          ok: false,
          detail: `Write blocked: label "${requestedLabel}" does not exist in ${repoSlug}.`,
        };
      }

      await applyIssueLabel(
        parsedRepo.owner,
        parsedRepo.repo,
        parsedAction.data.issueNumber,
        exactLabel.name,
      );
      return {
        ok: true,
        detail: `Applied label "${exactLabel.name}" to ${repoSlug}#${parsedAction.data.issueNumber}.`,
      };
    }

    // post_comment branch: re-check idempotency marker on GitHub, re-sanitize, prefix, and enforce <= 1000 chars.
    const alreadyHasMarker = await issueHasCommentMarker(
      parsedRepo.owner,
      parsedRepo.repo,
      parsedAction.data.issueNumber,
      AGENT_COMMENT_MARKER,
    );
    if (alreadyHasMarker) {
      return {
        ok: false,
        detail: `Write blocked: #${parsedAction.data.issueNumber} already has a comment containing "${AGENT_COMMENT_MARKER}".`,
      };
    }

    const rawBody = parsedAction.data.body ?? "";
    const sanitizedBody = sanitizeDraftReply(rawBody);
    if (!sanitizedBody) {
      return { ok: false, detail: "Write blocked: comment body is empty after sanitization." };
    }

    const fullComment = `${APPROVED_COMMENT_PREFIX}${sanitizedBody}`;
    if (fullComment.length > MAX_GITHUB_COMMENT_LENGTH) {
      return {
        ok: false,
        detail: `Write blocked: prefixed comment is ${fullComment.length} chars (max ${MAX_GITHUB_COMMENT_LENGTH}).`,
      };
    }

    await postIssueComment(
      parsedRepo.owner,
      parsedRepo.repo,
      parsedAction.data.issueNumber,
      fullComment,
    );
    return {
      ok: true,
      detail: `Posted approved comment on ${repoSlug}#${parsedAction.data.issueNumber}.`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, detail: `Write failed: ${message}` };
  }
}
