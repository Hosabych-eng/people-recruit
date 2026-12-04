"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type MouseEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { JobWithCounts } from "@/types";
import { CreatePipelineModal } from "@/components/pipelines/CreatePipelineModal";
import { EmailTemplatesPanel } from "@/components/pipelines/EmailTemplatesPanel";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { Toast } from "@/components/ui/Toast";
import { formControlClassName } from "@/components/ui/formStyles";
import { api } from "@/lib/api/client";
import { formatStageCountUk } from "@/lib/pipeline-stage-tags";

/** Lucide Trash2 paths — no lucide-react dependency in this repo. */
function Trash2({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M3 6h18" />
      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
      <line x1="10" x2="10" y1="11" y2="17" />
      <line x1="14" x2="14" y1="11" y2="17" />
    </svg>
  );
}

export function PipelineListView() {
  const router = useRouter();
  const [pipelines, setPipelines] = useState<JobWithCounts[]>([]);
  const [search, setSearch] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastVariant, setToastVariant] = useState<"success" | "error">("error");

  const loadPipelines = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const data = await api.jobs.list();
      setPipelines(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не вдалося завантажити воронки");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPipelines();
  }, [loadPipelines]);

  const filteredPipelines = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return pipelines;

    return pipelines.filter((pipeline) =>
      pipeline.title.toLowerCase().includes(query),
    );
  }, [pipelines, search]);

  const handleDelete = async (
    event: MouseEvent,
    pipeline: JobWithCounts,
  ) => {
    // stopPropagation keeps row navigation (Link) from firing if layout changes.
    event.preventDefault();
    event.stopPropagation();

    if (deletingId) return;

    const confirmed = window.confirm(
      `Видалити воронку "${pipeline.title}"?`,
    );
    if (!confirmed) return;

    setDeletingId(pipeline.id);

    try {
      // Backend: requireAdminUser + candidate/application guards; stages cascade.
      await api.jobs.delete(pipeline.id);
      setPipelines((current) =>
        current.filter((item) => item.id !== pipeline.id),
      );
      setToastVariant("success");
      setToastMessage(`Воронку «${pipeline.title}» видалено`);
    } catch (err) {
      setToastVariant("error");
      setToastMessage(
        err instanceof Error ? err.message : "Не вдалося видалити воронку",
      );
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-muted">
            Налаштування
          </p>
          <h1 className="text-xl font-semibold text-foreground">Воронки найму</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Керуйте етапами та автоматизацією для кожної посади.
          </p>
        </div>

        <Button size="sm" onClick={() => setIsCreateOpen(true)}>
          + Додати
        </Button>
      </div>

      <div className="mb-5">
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Пошук воронок…"
          className={formControlClassName}
        />
      </div>

      {error && (
        <div className="mb-4 flex items-center justify-between gap-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={loadPipelines}>
            Повторити
          </Button>
        </div>
      )}

      {isLoading ? (
        <div className="flex justify-center py-20">
          <Spinner className="h-8 w-8" />
        </div>
      ) : filteredPipelines.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card px-4 py-14 text-center">
          <p className="text-sm font-medium text-foreground">
            {search.trim() ? "Нічого не знайдено" : "Ще немає воронок"}
          </p>
          <p className="mt-1 text-sm text-muted">
            {search.trim()
              ? "Спробуйте інший пошуковий запит."
              : "Створіть першу воронку за допомогою кнопки «Додати»."}
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
          <ul className="divide-y divide-border">
            {filteredPipelines.map((pipeline) => (
              <li key={pipeline.id} className="flex items-stretch">
                <Link
                  href={`/pipelines/${pipeline.id}`}
                  className="flex min-w-0 flex-1 items-center justify-between gap-4 px-5 py-4 transition-colors hover:bg-slate-50"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-foreground">
                      {pipeline.title}
                    </p>
                    <p className="mt-1 text-xs text-muted">
                      {formatStageCountUk(pipeline._count.stages)}
                      {pipeline._count.candidates > 0 &&
                        ` · ${pipeline._count.candidates} кандидат(ів)`}
                    </p>
                  </div>
                  <span className="shrink-0 text-muted" aria-hidden>
                    →
                  </span>
                </Link>
                {/* /pipelines is ADMIN-only in middleware; always show trash here. */}
                <div className="flex items-center border-l border-border px-2">
                  <button
                    type="button"
                    aria-label={`Видалити воронку «${pipeline.title}»`}
                    title={`Видалити воронку «${pipeline.title}»`}
                    disabled={deletingId === pipeline.id}
                    className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                    onClick={(event) => void handleDelete(event, pipeline)}
                  >
                    {deletingId === pipeline.id ? (
                      <Spinner className="h-4 w-4" />
                    ) : (
                      <Trash2 className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <CreatePipelineModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onCreated={(jobId) => {
          loadPipelines();
          router.push(`/pipelines/${jobId}`);
        }}
      />

      <EmailTemplatesPanel />

      <Toast
        message={toastMessage}
        variant={toastVariant}
        onDismiss={() => setToastMessage(null)}
        durationMs={toastVariant === "error" ? 5200 : 3200}
      />
    </div>
  );
}
