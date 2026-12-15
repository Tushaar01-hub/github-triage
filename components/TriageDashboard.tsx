"use client";

import { useReducer, useRef, useState } from "react";
import {
  TriageEventSchema,
  type SignedProposedAction,
  type TriageEvent,
  type TriagePhaseName,
} from "../lib/events";
import type { RunMetrics } from "../lib/metrics";
import type { TriageResult } from "../lib/schemas";
import { AgentTimeline, type TimelineToolEntry } from "./AgentTimeline";
import { DemoSandboxPanel } from "./DemoSandboxPanel";
import { ProposedActions, type ActionUiState } from "./ProposedActions";
import { TriageResults } from "./TriageResults";

type UiStatus = "idle" | "running" | "stopped" | "error" | "done";

interface DashboardState {
  status: UiStatus;
  runId: string | null;
  phases: TriagePhaseName[];
  currentPhase: TriagePhaseName | null;
  toolEntries: TimelineToolEntry[];
  results: TriageResult[];
  issueTitles: Record<string, string>;
  actions: SignedProposedAction[];
  writeEnabled: boolean | null;
  actionStates: Record<string, ActionUiState>;
  metrics: RunMetrics | null;
  error: { code: string; message: string; retryable: boolean } | null;
}

const INITIAL_STATE: DashboardState = {
  status: "idle",
  runId: null,
  phases: [],
  currentPhase: null,
  toolEntries: [],
  results: [],
  issueTitles: {},
  actions: [],
  writeEnabled: null,
  actionStates: {},
  metrics: null,
  error: null,
};

type DashboardAction =
  | { type: "START" }
  | { type: "STOPPED" }
  | { type: "STREAM_ERROR"; code: string; message: string; retryable: boolean }
  | { type: "EVENT"; event: TriageEvent }
  | { type: "SET_ACTION_STATE"; actionId: string; nextState: ActionUiState };

function dashboardReducer(state: DashboardState, action: DashboardAction): DashboardState {
  switch (action.type) {
    case "START":
      return {
        ...INITIAL_STATE,
        status: "running",
      };

    case "STOPPED":
      return {
        ...state,
        status: "stopped",
      };

    case "STREAM_ERROR":
      return {
        ...state,
        status: "error",
        error: {
          code: action.code,
          message: action.message,
          retryable: action.retryable,
        },
      };

    case "SET_ACTION_STATE":
      return {
        ...state,
        actionStates: {
          ...state.actionStates,
          [action.actionId]: action.nextState,
        },
      };

    case "EVENT": {
      const ev = action.event;
      switch (ev.type) {
        case "run_started":
          return { ...state, runId: ev.runId };

        case "phase":
          return {
            ...state,
            currentPhase: ev.name,
            phases: state.phases.includes(ev.name) ? state.phases : [...state.phases, ev.name],
          };

        case "tool_call":
          return {
            ...state,
            toolEntries: [
              ...state.toolEntries,
              {
                id: ev.id,
                name: ev.name,
                args: ev.args,
                status: "running",
              },
            ],
          };

        case "tool_result":
          return {
            ...state,
            toolEntries: state.toolEntries.map((entry) =>
              entry.id === ev.id
                ? {
                    ...entry,
                    status: ev.error ? "error" : "done",
                    durationMs: ev.durationMs,
                    summary: ev.summary,
                    ...(ev.error !== undefined ? { error: ev.error } : {}),
                  }
                : entry,
            ),
          };

        case "results":
          return {
            ...state,
            results: ev.results,
            issueTitles: ev.issueTitles ?? {},
          };

        case "proposed_actions": {
          const initialStates: Record<string, ActionUiState> = {};
          for (const signed of ev.actions) {
            initialStates[signed.action.id] = { status: "pending" };
          }
          return {
            ...state,
            actions: ev.actions,
            writeEnabled: ev.writeEnabled,
            actionStates: initialStates,
          };
        }

        case "error":
          return {
            ...state,
            status: "error",
            error: {
              code: ev.code,
              message: ev.message,
              retryable: ev.retryable,
            },
          };

        case "done":
          return {
            ...state,
            status: "done",
            metrics: ev.metrics,
          };
      }
    }
  }
}

function parseRepoInput(raw: string): { owner: string; repo: string } | null {
  const parts = raw.trim().split("/");
  if (parts.length !== 2) {
    return null;
  }
  const owner = parts[0]?.trim() ?? "";
  const repo = parts[1]?.trim() ?? "";
  const pattern = /^[A-Za-z0-9_.-]{1,100}$/;
  if (!pattern.test(owner) || !pattern.test(repo)) {
    return null;
  }
  return { owner, repo };
}

interface TriageDashboardProps {
  defaultRepo: string;
}

export function TriageDashboard({ defaultRepo }: TriageDashboardProps) {
  const sandboxRepo = defaultRepo || process.env.NEXT_PUBLIC_DEFAULT_REPO || "";
  const [repoInput, setRepoInput] = useState(sandboxRepo);
  const [state, dispatch] = useReducer(dashboardReducer, INITIAL_STATE);
  const abortRef = useRef<AbortController | null>(null);

  const processNdjsonLine = (line: string): boolean => {
    const trimmed = line.trim();
    if (!trimmed) {
      return false;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(trimmed);
    } catch {
      return false;
    }

    const validated = TriageEventSchema.safeParse(parsedJson);
    if (!validated.success) {
      // Ignore unknown or malformed event payloads gracefully.
      return false;
    }
    dispatch({ type: "EVENT", event: validated.data });
    return validated.data.type === "error" || validated.data.type === "done";
  };

  const startTriage = async () => {
    const parsedRepo = parseRepoInput(repoInput);
    if (!parsedRepo) {
      dispatch({
        type: "STREAM_ERROR",
        code: "INVALID_INPUT",
        message: "Enter a valid repository in 'owner/repo' format (e.g. Tushaar01-hub/github-triage).",
        retryable: false,
      });
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    dispatch({ type: "START" });

    let sawTerminalEvent = false;

    try {
      const response = await fetch("/api/triage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsedRepo),
        signal: controller.signal,
      });

      if (!response.body) {
        dispatch({
          type: "STREAM_ERROR",
          code: "STREAM_ERROR",
          message: `Server returned HTTP ${response.status} with no response stream.`,
          retryable: response.status >= 500 || response.status === 429,
        });
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        // Keep the trailing incomplete chunk in buffer until the next read or EOF.
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (processNdjsonLine(line)) {
            sawTerminalEvent = true;
          }
        }
      }

      buffer += decoder.decode();
      if (buffer.trim() && processNdjsonLine(buffer)) {
        sawTerminalEvent = true;
      }

      if (!sawTerminalEvent && !controller.signal.aborted) {
        dispatch({
          type: "STREAM_ERROR",
          code: "STREAM_INCOMPLETE",
          message: "Stream ended unexpectedly before triage completed.",
          retryable: true,
        });
      }
    } catch (error) {
      if (controller.signal.aborted) {
        dispatch({ type: "STOPPED" });
        return;
      }
      const message =
        error instanceof Error ? error.message : "Network error while running triage.";
      dispatch({
        type: "STREAM_ERROR",
        code: "NETWORK_ERROR",
        message,
        retryable: true,
      });
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    dispatch({ type: "STOPPED" });
  };

  const handleApprove = async (signed: SignedProposedAction) => {
    const actionId = signed.action.id;
    dispatch({
      type: "SET_ACTION_STATE",
      actionId,
      nextState: { status: "applying" },
    });

    try {
      const response = await fetch("/api/actions/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: signed.action,
          signature: signed.signature,
          expiresAt: signed.expiresAt,
        }),
      });

      const payload = (await response.json()) as { ok?: boolean; detail?: string };
      if (response.ok && payload.ok) {
        dispatch({
          type: "SET_ACTION_STATE",
          actionId,
          nextState: {
            status: "applied",
            detail: payload.detail ?? "Action applied on GitHub.",
          },
        });
      } else {
        dispatch({
          type: "SET_ACTION_STATE",
          actionId,
          nextState: {
            status: "failed",
            detail: payload.detail ?? `Execution failed (HTTP ${response.status}).`,
          },
        });
      }
    } catch (error) {
      dispatch({
        type: "SET_ACTION_STATE",
        actionId,
        nextState: {
          status: "failed",
          detail: error instanceof Error ? error.message : "Network error executing action.",
        },
      });
    }
  };

  const handleReject = (actionId: string) => {
    dispatch({
      type: "SET_ACTION_STATE",
      actionId,
      nextState: { status: "rejected", detail: "Rejected by reviewer." },
    });
  };

  const isRunning = state.status === "running";

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <header className="mb-6">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          GitHub Issue Triage Agent
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Read-only LLM investigation with Zod guardrails and human-approved GitHub writes.
        </p>
      </header>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!isRunning) {
            void startTriage();
          }
        }}
        className="mb-6 rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
      >
        <label htmlFor="repo-input" className="block text-xs font-semibold uppercase tracking-wide text-slate-600">
          Target GitHub Repository (owner/repo)
        </label>
        <div className="mt-2 flex flex-col gap-2.5 sm:flex-row">
          <input
            id="repo-input"
            type="text"
            value={repoInput}
            onChange={(e) => setRepoInput(e.target.value)}
            placeholder="owner/repo"
            disabled={isRunning}
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none disabled:bg-slate-100"
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={isRunning}
              className="cursor-pointer rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isRunning ? "Running..." : "Run triage"}
            </button>
            {isRunning && (
              <button
                type="button"
                onClick={handleStop}
                className="cursor-pointer rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-100"
              >
                Stop
              </button>
            )}
          </div>
        </div>
      </form>

      <DemoSandboxPanel
        sandboxRepo={sandboxRepo}
        disabled={isRunning}
        onUseDemoRepo={(repo) => setRepoInput(repo)}
      />

      <div className="space-y-5">
        {state.status === "idle" && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-600">
            Enter a public <code>owner/repo</code> and click <strong>Run triage</strong> to stream
            agent steps and review proposed actions.
          </div>
        )}

        {isRunning && (
          <div className="flex items-center gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
            <span>
              Triage running{state.currentPhase ? ` — ${state.currentPhase}` : ""}...
            </span>
          </div>
        )}

        {state.status === "stopped" && (
          <div className="rounded-xl border border-slate-300 bg-slate-100 px-4 py-3 text-sm font-medium text-slate-800">
            Stopped — run cancelled before completion. No actions were executed.
          </div>
        )}

        {state.status === "error" && state.error && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
            <div>
              <p className="font-semibold">Error ({state.error.code})</p>
              <p className="mt-0.5 text-xs text-red-800">{state.error.message}</p>
            </div>
            {state.error.retryable && (
              <button
                type="button"
                onClick={() => void startTriage()}
                className="cursor-pointer rounded-md bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800"
              >
                Retry
              </button>
            )}
          </div>
        )}

        <AgentTimeline
          phases={state.phases}
          currentPhase={state.currentPhase}
          toolEntries={state.toolEntries}
          isRunning={isRunning}
        />

        <TriageResults
          results={state.results}
          issueTitles={state.issueTitles}
          isRunning={isRunning}
          hasCompleted={state.status === "done"}
        />

        <ProposedActions
          actions={state.actions}
          writeEnabled={state.writeEnabled}
          actionStates={state.actionStates}
          onApprove={handleApprove}
          onReject={handleReject}
        />

        {state.status === "done" && state.metrics && (
          <section className="rounded-xl border border-slate-200 bg-white px-5 py-4 text-xs text-slate-600 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="font-semibold text-slate-900">Run Metrics</span>
              <div className="flex flex-wrap gap-4">
                <span>Steps: {state.metrics.llmSteps}</span>
                <span>Tool calls: {state.metrics.toolCalls.length}</span>
                <span>
                  Tokens: {state.metrics.inputTokens} in / {state.metrics.outputTokens} out
                </span>
                <span>Time: {(state.metrics.wallTimeMs / 1000).toFixed(2)}s</span>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
