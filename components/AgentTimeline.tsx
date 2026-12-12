"use client";

import type { TriagePhaseName } from "../lib/events";

export interface TimelineToolEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: "running" | "done" | "error";
  durationMs?: number;
  summary?: string;
  error?: string;
}

interface AgentTimelineProps {
  phases: TriagePhaseName[];
  currentPhase: TriagePhaseName | null;
  toolEntries: TimelineToolEntry[];
  isRunning: boolean;
}

const PHASE_LABELS: Record<TriagePhaseName, string> = {
  gathering: "1. Gathering context (read-only tools)",
  structuring: "2. Structuring triage report",
  validating: "3. Running guardrails & comment checks",
};

function formatReadableArgs(args: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof args.owner === "string" && typeof args.repo === "string") {
    parts.push(`${args.owner}/${args.repo}`);
  }
  if (typeof args.issueNumber === "number") {
    parts.push(`#${args.issueNumber}`);
  }
  if (typeof args.limit === "number") {
    parts.push(`limit: ${args.limit}`);
  }
  if (typeof args.query === "string") {
    parts.push(`query: "${args.query}"`);
  }
  return parts.length > 0 ? parts.join(" · ") : JSON.stringify(args);
}

export function AgentTimeline({
  phases,
  currentPhase,
  toolEntries,
  isRunning,
}: AgentTimelineProps) {
  if (phases.length === 0 && toolEntries.length === 0) {
    return null;
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">Agent Execution Timeline</h2>
        <span className="text-xs text-slate-500">{toolEntries.length} tool call(s)</span>
      </div>

      {phases.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {phases.map((phase) => {
            const active = isRunning && currentPhase === phase;
            return (
              <span
                key={phase}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${
                  active
                    ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200"
                    : "bg-slate-100 text-slate-700"
                }`}
              >
                {active && (
                  <span className="h-2 w-2 animate-pulse rounded-full bg-blue-600" />
                )}
                {PHASE_LABELS[phase]}
              </span>
            );
          })}
        </div>
      )}

      {toolEntries.length > 0 && (
        <ol className="mt-4 space-y-2.5">
          {toolEntries.map((entry) => {
            const hasError = entry.status === "error" || Boolean(entry.error);
            return (
              <li
                key={entry.id}
                className={`rounded-lg border p-3 text-sm ${
                  hasError
                    ? "border-red-200 bg-red-50/60"
                    : "border-slate-200 bg-slate-50/70"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="rounded bg-slate-900 px-2 py-0.5 text-xs font-medium text-white">
                      {entry.name}
                    </code>
                    <span className="text-xs text-slate-600">
                      {formatReadableArgs(entry.args)}
                    </span>
                  </div>
                  <span
                    className={`text-xs font-medium ${
                      hasError
                        ? "text-red-700"
                        : entry.status === "running"
                          ? "text-blue-700"
                          : "text-slate-500"
                    }`}
                  >
                    {entry.status === "running"
                      ? "Running..."
                      : `${(entry.durationMs ?? 0).toFixed(0)} ms`}
                  </span>
                </div>

                {entry.summary && (
                  <p
                    className={`mt-1.5 text-xs ${
                      hasError ? "font-medium text-red-700" : "text-slate-700"
                    }`}
                  >
                    {entry.summary}
                  </p>
                )}

                <details className="mt-2">
                  <summary className="cursor-pointer text-xs font-medium text-slate-500 hover:text-slate-800">
                    Raw details
                  </summary>
                  <pre className="mt-1.5 overflow-x-auto rounded bg-slate-900 p-2.5 text-xs text-slate-100">
                    {JSON.stringify(
                      {
                        args: entry.args,
                        ...(entry.durationMs !== undefined
                          ? { durationMs: Number(entry.durationMs.toFixed(1)) }
                          : {}),
                        ...(entry.summary ? { summary: entry.summary } : {}),
                        ...(entry.error ? { error: entry.error } : {}),
                      },
                      null,
                      2,
                    )}
                  </pre>
                </details>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
