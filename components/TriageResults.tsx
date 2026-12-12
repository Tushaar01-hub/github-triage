"use client";

import type { TriageResult } from "../lib/schemas";

interface TriageResultsProps {
  results: TriageResult[];
  issueTitles: Record<string, string>;
  isRunning: boolean;
  hasCompleted: boolean;
}

const PRIORITY_STYLES: Record<TriageResult["priority"], string> = {
  high: "bg-red-50 text-red-700 ring-1 ring-red-200",
  medium: "bg-amber-50 text-amber-800 ring-1 ring-amber-200",
  low: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200",
};

export function TriageResults({
  results,
  issueTitles,
  isRunning,
  hasCompleted,
}: TriageResultsProps) {
  if (isRunning && results.length === 0) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <h2 className="text-base font-semibold text-slate-900">Triage Results</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {[1, 2].map((idx) => (
            <div
              key={idx}
              className="animate-pulse rounded-lg border border-slate-200 bg-slate-50 p-4"
            >
              <div className="h-4 w-2/3 rounded bg-slate-200" />
              <div className="mt-3 h-3 w-1/3 rounded bg-slate-200" />
              <div className="mt-3 h-3 w-full rounded bg-slate-200" />
              <div className="mt-1.5 h-3 w-4/5 rounded bg-slate-200" />
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (hasCompleted && results.length === 0) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-6 text-center shadow-xs">
        <h2 className="text-base font-semibold text-slate-900">Triage Results</h2>
        <p className="mt-2 text-sm text-slate-600">
          No open issues were found in this repository.
        </p>
      </section>
    );
  }

  if (results.length === 0) {
    return null;
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">
          Triage Results ({results.length})
        </h2>
        <span className="text-xs text-slate-500">All issue text rendered as plain text</span>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {results.map((item) => {
          const title = issueTitles[String(item.issueNumber)];
          const needsReview = item.category === "needs-human-review";

          return (
            <article
              key={item.issueNumber}
              className={`rounded-lg border p-4 ${
                item.suspicious
                  ? "border-red-300 bg-red-50/40"
                  : "border-slate-200 bg-slate-50/40"
              }`}
            >
              {item.suspicious && (
                <div className="mb-3 rounded-md border border-red-300 bg-red-100 px-3 py-2 text-xs text-red-900">
                  <p className="font-semibold">Suspicious / Prompt-Injection Flag</p>
                  <p className="mt-0.5">
                    {item.suspiciousReason ?? "Flagged for human review."}
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  #{item.issueNumber}
                  {title ? ` — ${title}` : ""}
                </h3>
              </div>

              <div className="mt-2.5 flex flex-wrap gap-1.5">
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                    needsReview
                      ? "bg-amber-100 text-amber-900 ring-1 ring-amber-300"
                      : "bg-slate-900 text-white"
                  }`}
                >
                  {item.category}
                </span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${
                    PRIORITY_STYLES[item.priority]
                  }`}
                >
                  {item.priority} priority
                </span>
                {item.duplicateOf !== null && (
                  <span className="rounded-full bg-purple-50 px-2.5 py-0.5 text-xs font-medium text-purple-800 ring-1 ring-purple-200">
                    Duplicate of #{item.duplicateOf}
                  </span>
                )}
              </div>

              <p className="mt-3 text-sm text-slate-700">{item.reason}</p>

              {item.draftReply && (
                <div className="mt-3 rounded-md border border-slate-200 bg-white p-2.5">
                  <p className="text-xs font-medium text-slate-500">Draft reply</p>
                  <p className="mt-1 whitespace-pre-wrap text-xs text-slate-800">
                    {item.draftReply}
                  </p>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
