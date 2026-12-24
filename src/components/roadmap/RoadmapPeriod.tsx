import { useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Pencil } from "lucide-react";
import { useId, useState, useRef } from "react";
import { invalidateRoadmaps } from "@/api/cache";
import { apiErrorMessage } from "@/api/error-message";
import { ApiError } from "@/api/http";
import {
  getGetRoadmapQueryKey,
  useGetRoadmap,
  useUpdateRoadmap,
} from "@/api/generated/endpoints/roadmaps/roadmaps";
import type { Roadmap } from "@roadmapper/api-contract/models";
import { Button } from "@roadmapper/ui/components/ui/button";
import {
  roadmapPeriodLabel,
  validateRoadmapPeriod,
  type RoadmapPeriod,
} from "@roadmapper/domain/roadmap";
import { useReadOnly } from "@/hooks/use-my-role";
import { fieldClass } from "@roadmapper/ui/lib/field";
import { keepFocus, keepFocusAfterSave } from "@/lib/keep-focus";

export function PeriodFields({
  value,
  onChange,
  disabled,
  errorId,
}: {
  value: RoadmapPeriod;
  onChange: (value: RoadmapPeriod) => void;
  disabled: boolean;
  errorId?: string;
}) {
  const id = useId();
  return (
    <div className="flex max-w-md flex-wrap gap-3">
      {(
        [
          ["startDate", "開始日"],
          ["dueDate", "完了予定日"],
        ] as const
      ).map(([key, label]) => (
        <div key={key} className="flex min-w-36 flex-1 flex-col gap-1.5">
          <label htmlFor={`${id}-${key}`} className="text-[13px] font-semibold">
            {label}
          </label>
          <input
            id={`${id}-${key}`}
            type="date"
            value={value[key] ?? ""}
            disabled={disabled}
            onChange={(event) => onChange({ ...value, [key]: event.target.value || null })}
            aria-invalid={errorId ? true : undefined}
            aria-describedby={errorId}
            className={fieldClass}
          />
        </div>
      ))}
    </div>
  );
}

export function RoadmapPeriodEditor({ roadmap: initial }: { roadmap: Roadmap }) {
  const query = useGetRoadmap(initial.workspaceId, initial.id);
  const roadmap = query.data?.data ?? initial;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState<RoadmapPeriod>({
    startDate: roadmap.startDate ?? null,
    dueDate: roadmap.dueDate ?? null,
  });
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(roadmap.version);
  const errorId = useId();
  const update = useUpdateRoadmap();
  const readOnly = useReadOnly(roadmap.workspaceId);
  const queryClient = useQueryClient();
  const openRef = useRef<HTMLButtonElement>(null);
  const close = () => {
    keepFocus(() => openRef.current);
    setEditing(false);
  };

  if (!editing || readOnly)
    return (
      <div className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted-foreground">
        <CalendarDays aria-hidden className="size-4" />
        <span>{roadmapPeriodLabel(roadmap)}</span>
        {!readOnly && (
          <Button
            ref={openRef}
            variant="ghost"
            size="sm"
            onClick={() => {
              setValue({ startDate: roadmap.startDate ?? null, dueDate: roadmap.dueDate ?? null });
              setVersion(roadmap.version);
              setError(null);
              setEditing(true);
            }}
          >
            <Pencil aria-hidden />
            <span>
              <span className="max-sm:sr-only">期間を</span>
              {roadmap.startDate || roadmap.dueDate ? "変更" : "設定"}
            </span>
          </Button>
        )}
      </div>
    );

  return (
    <form
      className="mt-2 space-y-3 rounded-sm border bg-surface-sunken p-3"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (update.isPending) return;
        const invalid = validateRoadmapPeriod(value);
        setError(invalid);
        if (invalid) {
          event.currentTarget.querySelector<HTMLInputElement>('input[type="date"]')?.focus();
          return;
        }
        update.mutate(
          { workspaceId: roadmap.workspaceId, roadmapId: roadmap.id, data: { version, ...value } },
          {
            onSuccess: (response) => {
              queryClient.setQueryData(
                getGetRoadmapQueryKey(roadmap.workspaceId, roadmap.id),
                response,
              );
              keepFocusAfterSave(() => openRef.current);
              setEditing(false);
            },
            onError: (cause) => setError(apiErrorMessage(cause)),
            onSettled: () =>
              invalidateRoadmaps(queryClient, roadmap.workspaceId, roadmap.projectId, roadmap.id),
          },
        );
      }}
    >
      <PeriodFields
        value={value}
        onChange={setValue}
        disabled={update.isPending}
        errorId={error ? errorId : undefined}
      />
      {error && (
        <p id={errorId} role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={update.isPending}>
          {update.isPending ? "保存中…" : "期間を保存"}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={update.isPending} onClick={close}>
          キャンセル
        </Button>
        {update.error instanceof ApiError && update.error.isVersionConflict && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setValue({ startDate: roadmap.startDate ?? null, dueDate: roadmap.dueDate ?? null });
              setVersion(roadmap.version);
              setError(null);
              update.reset();
            }}
          >
            最新の期間を読み直す
          </Button>
        )}
      </div>
    </form>
  );
}
