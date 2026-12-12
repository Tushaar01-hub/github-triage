export const DUPLICATE_SIMILARITY_THRESHOLD = 0.2;
export const MAX_CANDIDATES_PER_ISSUE = 3;

export interface DuplicateInputIssue {
  number: number;
  title: string;
  body?: string;
}

export interface DuplicateCandidate {
  a: number;
  b: number;
  score: number;
}

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by",
  "can", "could", "did", "do", "does", "for", "from", "had", "has", "have",
  "he", "her", "here", "him", "his", "how", "i", "if", "in", "into", "is",
  "it", "its", "just", "may", "me", "might", "more", "must", "my", "no",
  "nor", "not", "of", "on", "or", "our", "out", "she", "should", "so",
  "some", "such", "than", "that", "the", "their", "them", "then", "there",
  "these", "they", "this", "those", "through", "to", "too", "up", "us",
  "very", "was", "we", "were", "what", "when", "where", "which", "while",
  "who", "will", "with", "would", "you", "your",
]);

/**
 * Normalize untrusted issue text (title + body) into a deduplicated token set:
 * lowercase, strip markdown and punctuation, drop stopwords.
 */
function tokenizeIssueText(text: string): Set<string> {
  let normalized = text.toLowerCase();

  // Strip markdown images/links down to readable label text, and drop raw URLs.
  normalized = normalized
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, " $1 ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, " $1 ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[a-z0-9_-]*\s*/gi, " "))
    .replace(/[`*_~>#]/g, " ")
    .replace(/[^a-z0-9\s]/g, " ");

  const tokens = new Set<string>();
  for (const part of normalized.split(/\s+/)) {
    if (part.length < 2 || STOPWORDS.has(part)) {
      continue;
    }
    tokens.add(part);
  }
  return tokens;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) {
    return 0;
  }

  let intersection = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of smaller) {
    if (larger.has(token)) {
      intersection += 1;
    }
  }

  if (intersection === 0) {
    return 0;
  }
  const union = a.size + b.size - intersection;
  return intersection / union;
}

/**
 * Pure deterministic duplicate candidate finder using token-set Jaccard similarity.
 * Returns pairs { a, b, score } with score >= DUPLICATE_SIMILARITY_THRESHOLD,
 * sorted highest score first, capped at MAX_CANDIDATES_PER_ISSUE per issue.
 */
export function findDuplicateCandidates(
  issues: DuplicateInputIssue[],
): DuplicateCandidate[] {
  // Keep one entry per issue number, preferring the richer body if seen twice.
  const byNumber = new Map<number, DuplicateInputIssue>();
  for (const issue of issues) {
    const existing = byNumber.get(issue.number);
    if (!existing || (issue.body?.length ?? 0) > (existing.body?.length ?? 0)) {
      byNumber.set(issue.number, issue);
    }
  }

  const tokenized = [...byNumber.values()].map((issue) => ({
    number: issue.number,
    tokens: tokenizeIssueText(`${issue.title}\n${issue.body ?? ""}`),
  }));

  const rawPairs: DuplicateCandidate[] = [];
  for (let i = 0; i < tokenized.length; i++) {
    const left = tokenized[i];
    if (!left) continue;
    for (let j = i + 1; j < tokenized.length; j++) {
      const right = tokenized[j];
      if (!right) continue;

      const score = jaccardSimilarity(left.tokens, right.tokens);
      if (score >= DUPLICATE_SIMILARITY_THRESHOLD) {
        // Put the higher (typically newer) issue first so output reads e.g. #8 ~ #1.
        rawPairs.push({
          a: Math.max(left.number, right.number),
          b: Math.min(left.number, right.number),
          score: Number(score.toFixed(4)),
        });
      }
    }
  }

  rawPairs.sort((x, y) => y.score - x.score || y.a - x.a || x.b - y.b);

  // Cap to at most MAX_CANDIDATES_PER_ISSUE pairs involving any single issue.
  const counts = new Map<number, number>();
  const selected: DuplicateCandidate[] = [];
  for (const pair of rawPairs) {
    const countA = counts.get(pair.a) ?? 0;
    const countB = counts.get(pair.b) ?? 0;
    if (countA >= MAX_CANDIDATES_PER_ISSUE || countB >= MAX_CANDIDATES_PER_ISSUE) {
      continue;
    }
    counts.set(pair.a, countA + 1);
    counts.set(pair.b, countB + 1);
    selected.push(pair);
  }

  return selected;
}
