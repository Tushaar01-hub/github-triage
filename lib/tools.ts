import { tool } from "ai";
import { z } from "zod";
import {
  getIssueDetails,
  listOpenIssues,
  listRepoLabels,
  searchIssues,
} from "./github";
import type { ToolCallTiming } from "./metrics";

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
 * Convert thrown errors into a plain object so callers (LLM or MCP client)
 * see the failure reason instead of crashing.
 */
function toToolError(error: unknown): { error: string } {
  const message = error instanceof Error ? error.message : String(error);
  return { error: message };
}

const repoFields = {
  owner: z.string().min(1).describe("GitHub repository owner or organization, e.g. 'vercel'."),
  repo: z.string().min(1).describe("GitHub repository name without the owner, e.g. 'ai'."),
};

const listIssuesSchema = z.object({
  ...repoFields,
  limit: z
    .number()
    .describe("Maximum number of open issues to return (clamped to 1-20 in code, e.g. 10)."),
});

const getIssueDetailsSchema = z.object({
  ...repoFields,
  issueNumber: z
    .number()
    .int()
    .positive()
    .describe("The numeric GitHub issue number, e.g. 42."),
});

const searchIssuesSchema = z.object({
  ...repoFields,
  query: z
    .string()
    .min(1)
    .describe("Short keywords or error phrase to match against existing open and closed issues."),
});

const listRepoLabelsSchema = z.object({
  ...repoFields,
});

/**
 * Single source of truth for the 4 read-only tools.
 * Both the AI SDK toolset (`triageTools`) and the MCP server (`/api/mcp`) wrap these definitions.
 */
export const readToolSpecs = {
  list_issues: {
    description:
      "Fetch compact metadata for the newest open GitHub issues (excluding pull requests). " +
      "Use this first when starting a triage run to survey open issues and decide which ones need deeper inspection with get_issue_details.",
    inputSchema: listIssuesSchema,
    execute: async ({ owner, repo, limit }: z.infer<typeof listIssuesSchema>) => {
      try {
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
  },

  get_issue_details: {
    description:
      "Fetch the full issue body (up to 2000 chars) and the first 5 comments (up to 500 chars each) for a single issue. " +
      "Use this after list_issues whenever an issue is unclear, complex, potentially a duplicate, or needs comment context.",
    inputSchema: getIssueDetailsSchema,
    execute: async ({ owner, repo, issueNumber }: z.infer<typeof getIssueDetailsSchema>) => {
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
  },

  search_issues: {
    description:
      "Search both open and closed issues in the repository (up to 5 matches). " +
      "Use this when an issue sounds familiar or potentially duplicated to check whether a similar issue already exists.",
    inputSchema: searchIssuesSchema,
    execute: async ({ owner, repo, query }: z.infer<typeof searchIssuesSchema>) => {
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
  },

  list_repo_labels: {
    description:
      "List all labels currently defined in the repository along with their descriptions. " +
      "Always use this before suggesting any labels so you only recommend labels that actually exist.",
    inputSchema: listRepoLabelsSchema,
    execute: async ({ owner, repo }: z.infer<typeof listRepoLabelsSchema>) => {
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
  },
} as const;

/**
 * Wrap a tool's execute function with high-resolution wall-clock timing.
 */
function withTiming<TArgs, TResult>(
  toolName: string,
  fn: (args: TArgs) => Promise<TResult>,
  timings?: ToolCallTiming[],
): (args: TArgs) => Promise<TResult> {
  return async (args: TArgs) => {
    const start = performance.now();
    try {
      return await fn(args);
    } finally {
      timings?.push({
        toolName,
        durationMs: performance.now() - start,
      });
    }
  };
}

/**
 * Create a per-run AI SDK toolset that records each tool call's latency into `timings`.
 */
export function createTimedTriageTools(timings?: ToolCallTiming[]) {
  return {
    list_issues: tool({
      description: readToolSpecs.list_issues.description,
      inputSchema: readToolSpecs.list_issues.inputSchema,
      execute: withTiming("list_issues", readToolSpecs.list_issues.execute, timings),
    }),
    get_issue_details: tool({
      description: readToolSpecs.get_issue_details.description,
      inputSchema: readToolSpecs.get_issue_details.inputSchema,
      execute: withTiming("get_issue_details", readToolSpecs.get_issue_details.execute, timings),
    }),
    search_issues: tool({
      description: readToolSpecs.search_issues.description,
      inputSchema: readToolSpecs.search_issues.inputSchema,
      execute: withTiming("search_issues", readToolSpecs.search_issues.execute, timings),
    }),
    list_repo_labels: tool({
      description: readToolSpecs.list_repo_labels.description,
      inputSchema: readToolSpecs.list_repo_labels.inputSchema,
      execute: withTiming("list_repo_labels", readToolSpecs.list_repo_labels.execute, timings),
    }),
  };
}

/**
 * AI SDK toolset wrapping the shared read-only tool core.
 * Write tools (apply_label, post_comment) are never exposed to the model.
 */
export const triageTools = createTimedTriageTools();
