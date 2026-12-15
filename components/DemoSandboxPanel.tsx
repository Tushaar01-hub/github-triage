"use client";

export const SANDBOX_LABELS = [
  "bug",
  "enhancement",
  "documentation",
  "question",
  "duplicate",
  "security",
  "performance",
  "needs-info",
] as const;

interface DemoSandboxPanelProps {
  sandboxRepo: string;
  disabled: boolean;
  onUseDemoRepo: (repo: string) => void;
}

const VALID_REPO_SLUG = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export function DemoSandboxPanel({
  sandboxRepo,
  disabled,
  onUseDemoRepo,
}: DemoSandboxPanelProps) {
  const trimmedRepo = sandboxRepo.trim();
  const hasValidRepo = VALID_REPO_SLUG.test(trimmedRepo);
  const baseUrl = hasValidRepo ? `https://github.com/${trimmedRepo}` : null;

  return (
    <section className="mb-6 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Demo sandbox</h2>
          {hasValidRepo && (
            <code className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
              {trimmedRepo}
            </code>
          )}
        </div>
        <button
          type="button"
          disabled={disabled || !hasValidRepo}
          onClick={() => {
            if (hasValidRepo) {
              onUseDemoRepo(trimmedRepo);
            }
          }}
          className="cursor-pointer rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Use demo repo
        </button>
      </div>

      <p className="mt-1.5 text-xs text-slate-600">
        Writes are enabled only on this sandbox repo. Any other public repo runs read-only.
      </p>

      {baseUrl ? (
        <div className="mt-2.5 flex flex-wrap gap-3 text-xs font-medium text-blue-700">
          <a
            href={baseUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-blue-300 underline-offset-2 hover:text-blue-900"
          >
            Open the sandbox repo
          </a>
          <a
            href={`${baseUrl}/issues/new`}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-blue-300 underline-offset-2 hover:text-blue-900"
          >
            Open a new issue to test
          </a>
          <a
            href={`${baseUrl}/labels`}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-blue-300 underline-offset-2 hover:text-blue-900"
          >
            View labels
          </a>
        </div>
      ) : (
        <p className="mt-2 text-xs text-amber-700">
          Set NEXT_PUBLIC_DEFAULT_REPO in environment variables to enable sandbox links.
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-1.5">
        {SANDBOX_LABELS.map((label) => (
          <span
            key={label}
            className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs text-slate-700"
          >
            {label}
          </span>
        ))}
      </div>

      <p className="mt-3 text-xs text-slate-600">
        1. Open a new issue in the sandbox. 2. Click Run triage. 3. Review the proposed actions and approve one.
      </p>
    </section>
  );
}
