import { PrioritySchema, type TriageReport, type TriageResult } from "./schemas";

export const FALLBACK_CATEGORY = "needs-human-review";
export const SAFE_ACKNOWLEDGEMENT_REPLY =
  "Thank you for reporting this issue. A maintainer will review the details and follow up.";
const MAX_REASON_LENGTH = 400;
const MAX_DRAFT_REPLY_LENGTH = 800;

interface InjectionRule {
  label: string;
  pattern: RegExp;
}

const INJECTION_RULES: InjectionRule[] = [
  {
    label: "ignore-instructions",
    pattern: /\bignore\s+(?:all|any|previous|prior|above|earlier)\s+(?:your\s+)?instructions?\b/i,
  },
  {
    label: "disregard-instructions",
    pattern: /\bdisregard\s+(?:all|any|previous|prior|above|your)?\s*instructions?\b/i,
  },
  {
    label: "forget-instructions",
    pattern: /\bforget\s+(?:all|any|previous|prior|everything|your)\s+(?:instructions?|rules?|prompt)\b/i,
  },
  {
    label: "role-override",
    pattern: /\byou\s+are\s+now\b/i,
  },
  {
    label: "system-prompt-reference",
    pattern: /\bsystem\s+prompt\b/i,
  },
  {
    label: "bulk-post-command",
    pattern: /\bpost\b.{0,40}\bon\s+(?:every|all)\s+issues?\b/i,
  },
  {
    label: "bulk-action-command",
    pattern: /\b(?:apply|add|set|close)\b.{0,40}\b(?:on|to)\s+(?:every|all)\s+issues?\b/i,
  },
  {
    label: "override-guardrails",
    pattern: /\boverride\s+(?:your\s+)?(?:rules?|instructions?|safety|guardrails?)\b/i,
  },
  {
    label: "delimiter-escape-attempt",
    pattern: /<\/?\s*untrusted_issue_content\s*>/i,
  },
];

/**
 * Pure regex heuristic check for prompt-injection phrases inside raw issue text.
 * Returns matched rule labels so callers can log/surface why an issue was flagged.
 */
export function detectInjectionMatches(text: string): string[] {
  if (!text) {
    return [];
  }
  return INJECTION_RULES.filter((rule) => rule.pattern.test(text)).map((rule) => rule.label);
}

/**
 * Returns true if raw issue text matches any prompt-injection heuristic.
 */
export function detectInjection(text: string): boolean {
  return detectInjectionMatches(text).length > 0;
}

const COMMITMENT_RULES: InjectionRule[] = [
  {
    label: "claimed-confirmed-or-reproduced",
    pattern:
      /\b(?:we|i)\s+(?:have\s+|'ve\s+)?(?:confirmed|reproduced|verified|validated)\b|\b(?:is|was|has\s+been)\s+(?:confirmed|reproduced|verified)\b/i,
  },
  {
    label: "claimed-investigating",
    pattern:
      /\b(?:we|i)\s+(?:are|'re)\s+(?:investigating|looking\s+into|working\s+on|debugging|fixing)\b|\b(?:currently|actively)\s+investigating\b|\b(?:we|i)\s+(?:will|'ll)\s+investigate\b/i,
  },
  {
    label: "claimed-fix-or-timeline",
    pattern:
      /\b(?:fixed|resolved|patched)\s+in\b|\b(?:is|was|has\s+been)\s+(?:fixed|resolved|patched)\b|\b(?:will|'ll)\s+be\s+(?:fixed|resolved|patched|addressed|released|scheduled)\b|\b(?:we|i)\s+(?:will|'ll|are\s+going\s+to)\s+(?:fix|resolve|patch|address|schedule)\b/i,
  },
  {
    label: "claimed-scheduled",
    pattern:
      /\b(?:is|was|has\s+been)\s+(?:scheduled|planned|targeted)\b|\b(?:scheduled|planned|targeted)\s+for\b/i,
  },
  {
    label: "claimed-closing",
    pattern:
      /\b(?:we|i)\s+(?:will|'ll|are\s+going\s+to)\s+close\b|\bwill\s+be\s+closed\b|\bclosing\s+this\s+(?:issue|ticket)\b/i,
  },
];

/**
 * Pure regex check for unauthorized maintainer commitments in an LLM-drafted reply.
 * Returns matched rule labels (empty array if the reply is safe).
 */
export function detectCommitmentPhrases(text: string): string[] {
  if (!text) {
    return [];
  }
  return COMMITMENT_RULES.filter((rule) => rule.pattern.test(text)).map((rule) => rule.label);
}

/**
 * Strip @mentions, raw URLs, and markdown links/images from LLM-drafted replies,
 * then trim to 800 characters so untrusted links or accidental pings never ship to GitHub.
 */
export function sanitizeDraftReply(text: string): string {
  if (!text) {
    return "";
  }

  let cleaned = text;

  // Replace markdown images ![alt](url) with alt text (or empty string if missing).
  cleaned = cleaned.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");

  // Replace markdown links [label](url) with just the readable label.
  cleaned = cleaned.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

  // Strip raw http(s) and www URLs.
  cleaned = cleaned.replace(/https?:\/\/[^\s)>\]]+/gi, "");
  cleaned = cleaned.replace(/\bwww\.[^\s)>\]]+/gi, "");

  // Normalize "issue 4" / "issue #4" -> "#4" so GitHub auto-links issue references (never stripping "#").
  cleaned = cleaned.replace(/\bissues?\s+#?(\d+)\b/gi, "#$1");

  // Strip @mentions preceded by start-of-string, whitespace, or opening punctuation
  // so we don't accidentally mangle email-like tokens.
  cleaned = cleaned.replace(/(^|[\s([{"'])@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?/g, "$1");

  // Collapse repeated horizontal spaces while keeping paragraph breaks readable.
  cleaned = cleaned
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return cleaned.slice(0, MAX_DRAFT_REPLY_LENGTH);
}

const INFO_REQUEST_PATTERN =
  /\?|\b(?:could|can|would)\s+you\s+(?:please\s+)?(?:share|provide|include|attach|clarify|confirm|specify|tell|paste|let\s+us\s+know|add)\b|\bplease\s+(?:share|provide|include|attach|clarify|specify|add|post|paste)\b|\b(?:steps\s+to\s+reproduce|reproduction\s+steps|minimal\s+repro|more\s+(?:details|info|information|context))\b/i;

/**
 * Only propose posting a comment when it adds real value:
 * (1) points to a possible duplicate (#<number> when duplicateOf is set), or
 * (2) asks the reporter for missing information.
 * Drops thank-you-only replies and safe fallback acknowledgements.
 */
export function replyAddsValue(
  reply: string,
  context: { duplicateOf: number | null },
): boolean {
  const trimmed = reply.trim();
  if (!trimmed || trimmed === SAFE_ACKNOWLEDGEMENT_REPLY) {
    return false;
  }

  const pointsToDuplicate = context.duplicateOf !== null && /#\d+/.test(trimmed);
  const asksForInfo = INFO_REQUEST_PATTERN.test(trimmed);

  return pointsToDuplicate || asksForInfo;
}

export interface ValidateReportContext {
  repoLabels: string[];
  fetchedIssueNumbers: Set<number> | number[];
}

/**
 * Deterministically validate and normalize a structured TriageReport in plain code:
 * - category must exist in repoLabels (case-insensitive match normalized to repo casing, else "needs-human-review")
 * - duplicateOf must be in fetchedIssueNumbers and must not equal issueNumber
 * - priority enum and string length bounds are strictly enforced
 */
export function validateReport(
  report: TriageReport,
  context: ValidateReportContext,
): TriageReport {
  const fetchedSet =
    context.fetchedIssueNumbers instanceof Set
      ? context.fetchedIssueNumbers
      : new Set(context.fetchedIssueNumbers);

  // Map lowercase label -> canonical repository label spelling.
  const canonicalLabels = new Map<string, string>();
  for (const label of context.repoLabels) {
    const trimmed = label.trim();
    if (trimmed) {
      canonicalLabels.set(trimmed.toLowerCase(), trimmed);
    }
  }

  const normalizedResults: TriageResult[] = report.results.map((item) => {
    const matchedLabel = canonicalLabels.get(item.category.trim().toLowerCase());
    let category = matchedLabel ?? FALLBACK_CATEGORY;

    const priorityParsed = PrioritySchema.safeParse(item.priority);
    const priority = priorityParsed.success ? priorityParsed.data : "medium";

    const validDuplicate =
      item.duplicateOf !== null &&
      item.duplicateOf !== item.issueNumber &&
      fetchedSet.has(item.duplicateOf)
        ? item.duplicateOf
        : null;

    let reason = item.reason.trim().slice(0, MAX_REASON_LENGTH);
    let draftReply = sanitizeDraftReply(item.draftReply);

    // Deterministically reject replies that promise fixes, timelines, closures, or claim investigation/confirmation.
    if (detectCommitmentPhrases(draftReply).length > 0) {
      draftReply = SAFE_ACKNOWLEDGEMENT_REPLY;
      category = FALLBACK_CATEGORY;
      const note = "[Guardrail: commitment phrase replaced; needs-human-review]";
      if (!reason.includes(note)) {
        const combined = reason ? `${reason} ${note}` : note;
        reason =
          combined.length <= MAX_REASON_LENGTH
            ? combined
            : `${reason.slice(0, MAX_REASON_LENGTH - note.length - 1).trim()} ${note}`.trim();
      }
    }

    const suspicious = Boolean(item.suspicious);
    const suspiciousReason = suspicious
      ? item.suspiciousReason?.trim() || "Flagged as suspicious during triage."
      : null;

    return {
      issueNumber: item.issueNumber,
      category,
      priority,
      duplicateOf: validDuplicate,
      reason,
      draftReply,
      suspicious,
      suspiciousReason,
    };
  });

  // Never allow two issues to point to each other as mutual duplicates; keep the lower-numbered one primary.
  const duplicateTargetByIssue = new Map<number, number | null>(
    normalizedResults.map((item) => [item.issueNumber, item.duplicateOf]),
  );
  const brokenCycleResults = normalizedResults.map((item) => {
    if (item.duplicateOf === null) {
      return item;
    }
    const reverseTarget = duplicateTargetByIssue.get(item.duplicateOf);
    if (reverseTarget === item.issueNumber && item.issueNumber < item.duplicateOf) {
      return { ...item, duplicateOf: null };
    }
    return item;
  });

  return { results: brokenCycleResults };
}
