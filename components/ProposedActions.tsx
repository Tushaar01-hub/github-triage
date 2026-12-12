"use client";

import type { SignedProposedAction } from "../lib/events";

export type ActionUiStatus = "pending" | "applying" | "applied" | "failed" | "rejected";

export interface ActionUiState {
  status: ActionUiStatus;
  detail?: string;
}

interface ProposedActionsProps {
  actions: SignedProposedAction[];
  writeEnabled: boolean | null;
  actionStates: Record<string, ActionUiState>;
  onApprove: (signedAction: SignedProposedAction) => void;
  onReject: (actionId: string) => void;
}

const APPROVED_COMMENT_PREFIX =
  "Drafted by the triage agent, approved by a maintainer.\n\n";

export function ProposedActions({
  actions,
  writeEnabled,
  actionStates,
  onApprove,
  onReject,
}: ProposedActionsProps) {
  if (writeEnabled === null) {
    return null;
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">
          Proposed Actions ({actions.length})
        </h2>
        <span className="text-xs text-slate-500">Human approval required per action</span>
      </div>

      {!writeEnabled ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-medium">Read-only mode</p>
          <p className="mt-1 text-xs text-amber-800">
            Writes are disabled for this repository because it does not match the server&apos;s{" "}
            <code>WRITE_ALLOWED_REPO</code>. Triage results are shown above without write actions.
          </p>
        </div>
      ) : actions.length === 0 ? (
        <p className="mt-3 text-sm text-slate-600">
          No actions proposed (labels and comments are already up to date, or issues need human review).
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {actions.map((signed) => {
            const { action } = signed;
            const uiState = actionStates[action.id] ?? { status: "pending" as const };

            return (
              <li
                key={action.id}
                className="rounded-lg border border-slate-200 bg-slate-50/60 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-slate-900 px-2 py-0.5 text-xs font-medium text-white">
                        {action.type}
                      </span>
                      <span className="text-sm font-semibold text-slate-900">
                        Issue #{action.issueNumber}
                      </span>
                      {action.type === "apply_label" && action.label && (
                        <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-800 ring-1 ring-blue-200">
                          + {action.label}
                        </span>
                      )}
                    </div>

                    <p className="mt-1.5 text-xs text-slate-600">{action.rationale}</p>

                    {action.type === "post_comment" && action.body && (
                      <div className="mt-2.5 rounded-md border border-slate-200 bg-white p-2.5">
                        <p className="text-xs font-medium text-slate-500">
                          Comment that will be posted:
                        </p>
                        <p className="mt-1 whitespace-pre-wrap text-xs text-slate-800">
                          {`${APPROVED_COMMENT_PREFIX}${action.body}`}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {uiState.status === "pending" && (
                      <>
                        <button
                          type="button"
                          onClick={() => onApprove(signed)}
                          className="cursor-pointer rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => onReject(action.id)}
                          className="cursor-pointer rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          Reject
                        </button>
                      </>
                    )}

                    {uiState.status === "applying" && (
                      <span className="rounded-md bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700">
                        Applying...
                      </span>
                    )}

                    {uiState.status === "applied" && (
                      <span className="rounded-md bg-emerald-100 px-3 py-1.5 text-xs font-semibold text-emerald-800">
                        Applied
                      </span>
                    )}

                    {uiState.status === "rejected" && (
                      <span className="rounded-md bg-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700">
                        Rejected
                      </span>
                    )}

                    {uiState.status === "failed" && (
                      <button
                        type="button"
                        onClick={() => onApprove(signed)}
                        className="cursor-pointer rounded-md bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                </div>

                {uiState.detail && (
                  <p
                    className={`mt-2 text-xs ${
                      uiState.status === "failed"
                        ? "font-medium text-red-700"
                        : "text-emerald-700"
                    }`}
                  >
                    {uiState.detail}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
