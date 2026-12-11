const GITHUB_API_BASE = "https://api.github.com";
const REQUEST_TIMEOUT_MS = 15_000;

export interface IssueSummary {
  number: number;
  title: string;
  labels: string[];
  commentsCount: number;
  bodyPreview: string;
}

export interface IssueComment {
  author: string;
  createdAt: string;
  body: string;
}

export interface IssueDetails {
  number: number;
  title: string;
  state: string;
  author: string;
  labels: string[];
  createdAt: string;
  body: string;
  comments: IssueComment[];
}

export interface IssueSearchHit {
  number: number;
  title: string;
  state: string;
}

export interface RepoLabel {
  name: string;
  description: string | null;
}

interface GitHubLabelApi {
  name: string;
  description: string | null;
}

export interface IssueStateInfo {
  number: number;
  state: string;
  isPullRequest: boolean;
}

interface GitHubIssueApi {
  number: number;
  title: string;
  state: string;
  body: string | null;
  comments: number;
  created_at: string;
  user: { login: string } | null;
  labels: Array<GitHubLabelApi | string>;
  // GitHub's /issues endpoint returns both issues and pull requests; PRs include this field.
  pull_request?: unknown;
}

interface GitHubCommentApi {
  user: { login: string } | null;
  created_at: string;
  body: string | null;
}

interface GitHubSearchApi {
  items: GitHubIssueApi[];
}

/**
 * Shared HTTP helper for GitHub REST API calls.
 * Always throws a human-readable Error on network, timeout, or HTTP failures.
 */
async function githubFetch<T>(
  path: string,
  options: { method?: "GET" | "POST"; body?: unknown; requireAuth?: boolean } = {},
): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "github-triage-agent",
  };

  const token = process.env.GITHUB_TOKEN?.trim();
  if (options.requireAuth && !token) {
    throw new Error("GITHUB_TOKEN is not set. A token is required to perform write actions.");
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const init: RequestInit = {
    method,
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  };

  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(`${GITHUB_API_BASE}${path}`, init);
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error(`GitHub API request timed out after ${REQUEST_TIMEOUT_MS / 1000}s (${path}).`);
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Network error calling GitHub API (${path}): ${reason}`);
  }

  if (!response.ok) {
    let apiMessage = response.statusText;
    try {
      const errorBody = (await response.json()) as { message?: string };
      if (errorBody.message) {
        apiMessage = errorBody.message;
      }
    } catch {
      // Ignore JSON parse failures on non-JSON error responses.
    }

    if (response.status === 401) {
      throw new Error(`GitHub authentication failed (401): ${apiMessage}. Check GITHUB_TOKEN.`);
    }
    if (response.status === 403) {
      const remaining = response.headers.get("x-ratelimit-remaining");
      if (remaining === "0") {
        const resetHeader = response.headers.get("x-ratelimit-reset");
        const resetNote = resetHeader
          ? ` Resets at ${new Date(Number(resetHeader) * 1000).toISOString()}.`
          : "";
        throw new Error(`GitHub API rate limit exceeded (403).${resetNote}`);
      }
      throw new Error(`GitHub access forbidden (403) at ${path}: ${apiMessage}`);
    }
    if (response.status === 404) {
      throw new Error(`GitHub resource not found (404) at ${path}. Verify owner, repo, and issue number.`);
    }
    if (response.status === 422) {
      throw new Error(`GitHub rejected request parameters (422) at ${path}: ${apiMessage}`);
    }
    throw new Error(`GitHub API error (${response.status}) at ${path}: ${apiMessage}`);
  }

  return (await response.json()) as T;
}

function extractLabelNames(labels: Array<GitHubLabelApi | string>): string[] {
  return labels.map((label) => (typeof label === "string" ? label : label.name));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * Fetch open issues (excluding pull requests) with compact metadata only.
 */
export async function listOpenIssues(
  owner: string,
  repo: string,
  limit: number,
): Promise<IssueSummary[]> {
  const safeLimit = clamp(limit, 1, 20);
  // Request extra items because GitHub's /issues endpoint mixes PRs with issues.
  const perPage = Math.min(safeLimit * 2, 100);
  const path =
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}` +
    `/issues?state=open&sort=created&direction=desc&per_page=${perPage}`;

  const rawItems = await githubFetch<GitHubIssueApi[]>(path);

  return rawItems
    .filter((item) => item.pull_request === undefined)
    .slice(0, safeLimit)
    .map((item) => ({
      number: item.number,
      title: item.title,
      labels: extractLabelNames(item.labels),
      commentsCount: item.comments,
      bodyPreview: (item.body ?? "").slice(0, 200),
    }));
}

/**
 * Fetch full details for one issue, trimming body (2000 chars) and first 5 comments (500 chars each).
 */
export async function getIssueDetails(
  owner: string,
  repo: string,
  issueNumber: number,
): Promise<IssueDetails> {
  const basePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}`;
  const [issue, comments] = await Promise.all([
    githubFetch<GitHubIssueApi>(basePath),
    githubFetch<GitHubCommentApi[]>(`${basePath}/comments?per_page=5`),
  ]);

  if (issue.pull_request !== undefined) {
    throw new Error(`Item #${issueNumber} in ${owner}/${repo} is a pull request, not an issue.`);
  }

  return {
    number: issue.number,
    title: issue.title,
    state: issue.state,
    author: issue.user?.login ?? "unknown",
    labels: extractLabelNames(issue.labels),
    createdAt: issue.created_at,
    body: (issue.body ?? "").slice(0, 2000),
    comments: comments.slice(0, 5).map((comment) => ({
      author: comment.user?.login ?? "unknown",
      createdAt: comment.created_at,
      body: (comment.body ?? "").slice(0, 500),
    })),
  };
}

/**
 * Search both open and closed issues in a repo to spot potential duplicates.
 */
export async function searchIssues(
  owner: string,
  repo: string,
  query: string,
): Promise<IssueSearchHit[]> {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) {
    throw new Error("Search query must not be empty.");
  }

  // `is:issue` restricts GitHub search to issues (both open and closed), excluding PRs.
  const q = `repo:${owner}/${repo} is:issue ${trimmedQuery}`;
  const path = `/search/issues?q=${encodeURIComponent(q)}&per_page=5`;
  const data = await githubFetch<GitHubSearchApi>(path);

  return data.items.slice(0, 5).map((item) => ({
    number: item.number,
    title: item.title,
    state: item.state,
  }));
}

/**
 * Fetch all labels defined in the repository so the agent never invents label names.
 */
export async function listRepoLabels(owner: string, repo: string): Promise<RepoLabel[]> {
  const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/labels?per_page=100`;
  const labels = await githubFetch<GitHubLabelApi[]>(path);

  return labels.map((label) => ({
    name: label.name,
    description: label.description,
  }));
}

/**
 * Fetch lightweight issue state so write actions can verify the issue exists and is open.
 */
export async function getIssueState(
  owner: string,
  repo: string,
  issueNumber: number,
): Promise<IssueStateInfo> {
  const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}`;
  const issue = await githubFetch<GitHubIssueApi>(path);

  return {
    number: issue.number,
    state: issue.state,
    isPullRequest: issue.pull_request !== undefined,
  };
}

/**
 * Apply a single existing label to a GitHub issue (requires GITHUB_TOKEN).
 */
export async function applyIssueLabel(
  owner: string,
  repo: string,
  issueNumber: number,
  label: string,
): Promise<void> {
  const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/labels`;
  await githubFetch<unknown>(path, {
    method: "POST",
    body: { labels: [label] },
    requireAuth: true,
  });
}

/**
 * Post a comment on a GitHub issue (requires GITHUB_TOKEN).
 */
export async function postIssueComment(
  owner: string,
  repo: string,
  issueNumber: number,
  body: string,
): Promise<void> {
  const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/comments`;
  await githubFetch<unknown>(path, {
    method: "POST",
    body: { body },
    requireAuth: true,
  });
}

/**
 * Paginate through an issue's comments to check whether any comment already contains `marker`.
 * Used both before proposing comments and as a server-side idempotency check before posting.
 */
export async function issueHasCommentMarker(
  owner: string,
  repo: string,
  issueNumber: number,
  marker: string,
): Promise<boolean> {
  const perPage = 100;
  const maxPages = 10;

  for (let page = 1; page <= maxPages; page++) {
    const path =
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}` +
      `/issues/${issueNumber}/comments?per_page=${perPage}&page=${page}`;
    const comments = await githubFetch<GitHubCommentApi[]>(path);

    if (comments.some((comment) => (comment.body ?? "").includes(marker))) {
      return true;
    }

    if (comments.length < perPage) {
      break;
    }
  }

  return false;
}
