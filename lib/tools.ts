import { tool } from "ai";
import { z } from "zod";
import {
  getIssueDetails,
  listOpenIssues,
  listRepoLabels,
  searchIssues,
} from "./github.js";

const UNTRUSTED_OPEN = "<untrusted_issue_content>";
const UNTRUSTED_CLOSE = "</untrusted_issue_content>";

/**
 * Neutralize any embedded delimiter tags inside user-authored text so an attacker
 * cannot close <untrusted_issue_content> early to inject instructions.
 */
function sanitizeDelimiters(text: string): string {
  return text.replace(/<\/?\s*untrusted_issue_content\s*>/gi, "[stripped-delimiter]");
}

/**
 * Wrap untrusted issue/comment text in explicit delimiters after neutralizing embedded tags.
 */
function wrapUntrustedContent(text: string): string {
  return `${UNTRUSTED_OPEN}\n${sanitizeDelimiters(text)}\n${UNTRUSTED_CLOSE}`;
}

/**
 * Convert thrown errors into a plain object so the LLM sees the failure reason
 * and can recover or report it instead of crashing the agent loop.
 */
function toToolError(error: unknown): { error: string } {
  const message = error instanceof Error ? error.message : String(error);
  return { error: message };
}

const repoFields = {
  owner: z.string().min(1).describe("GitHub repository owner or organization, e.g. 'vercel'."),
  repo: z.string().min(1).describe("GitHub repository name without the owner, e.g. 'ai'."),
};

/**
 * Read-only tools exposed to the Phase 1 triage agent.
 * Write tools (apply_label, post_comment) are intentionally excluded until Phase 2.
 */
export const triageTools = {
  list_issues: tool({
    description:
      "Fetch compact metadata for the newest open GitHub issues (excluding pull requests). " +
      "Use this first when starting a triage run to survey open issues and decide which ones need deeper inspection with get_issue_details.",
    inputSchema: z.object({
      ...repoFields,
      limit: z
        .number()
        .describe("Maximum number of open issues to return (clamped to 1-20 in code, e.g. 10)."),
    }),
    execute: async ({ owner, repo, limit }) => {
      try {
        // Clamp again at the tool boundary so invalid model inputs (e.g. 0 or 500) stay safe.
        const clampedLimit = Math.min(20, Math.max(1, Math.trunc(limit)));
        const issues = await listOpenIssues(owner, repo, clampedLimit);
        return {
          count: issues.length,
          issues: issues.map((issue) => ({
            ...issue,
            title: sanitizeDelimiters(issue.title),
            bodyPreview: sanitizeDelimiters(issue.bodyPreview),
          })),
        };
      } catch (error) {
        return toToolError(error);
      }
    },
  }),

  get_issue_details: tool({
    description:
      "Fetch the full issue body (up to 2000 chars) and the first 5 comments (up to 500 chars each) for a single issue. " +
      "Use this after list_issues whenever an issue is unclear, complex, potentially a duplicate, or needs comment context.",
    inputSchema: z.object({
      ...repoFields,
      issueNumber: z
        .number()
        .int()
        .positive()
        .describe("The numeric GitHub issue number, e.g. 42."),
    }),
    execute: async ({ owner, repo, issueNumber }) => {
      try {
        const details = await getIssueDetails(owner, repo, issueNumber);
        return {
          number: details.number,
          state: details.state,
          author: details.author,
          labels: details.labels,
          createdAt: details.createdAt,
          // Wrap ALL user-authored issue text as untrusted data.
          title: wrapUntrustedContent(details.title),
          body: wrapUntrustedContent(details.body),
          comments: details.comments.map((comment) => ({
            author: comment.author,
            createdAt: comment.createdAt,
            body: wrapUntrustedContent(comment.body),
          })),
        };
      } catch (error) {
        return toToolError(error);
      }
    },
  }),

  search_issues: tool({
    description:
      "Search both open and closed issues in the repository (up to 5 matches). " +
      "Use this when an issue sounds familiar or potentially duplicated to check whether a similar issue already exists.",
    inputSchema: z.object({
      ...repoFields,
      query: z
        .string()
        .min(1)
        .describe("Short keywords or error phrase to match against existing open and closed issues."),
    }),
    execute: async ({ owner, repo, query }) => {
      try {
        const matches = await searchIssues(owner, repo, query);
        return {
          count: matches.length,
          matches: matches.map((match) => ({
            ...match,
            title: sanitizeDelimiters(match.title),
          })),
        };
      } catch (error) {
        return toToolError(error);
      }
    },
  }),

  list_repo_labels: tool({
    description:
      "List all labels currently defined in the repository along with their descriptions. " +
      "Always use this before suggesting any labels so you only recommend labels that actually exist.",
    inputSchema: z.object({
      ...repoFields,
    }),
    execute: async ({ owner, repo }) => {
      try {
        const labels = await listRepoLabels(owner, repo);
        return {
          count: labels.length,
          labels,
        };
      } catch (error) {
        return toToolError(error);
      }
    },
  }),
};
