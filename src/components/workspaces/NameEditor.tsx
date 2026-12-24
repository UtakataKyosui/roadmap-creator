import { useId, useRef, useState } from "react";
import { apiErrorMessage } from "@/api/error-message";
import { ApiError } from "@/api/http";
import { Button } from "@roadmapper/ui/components/ui/button";
import { fieldClass } from "@roadmapper/ui/lib/field";
import { cn } from "@roadmapper/ui/lib/utils";

export function NameEditor({
  initial,
  label,
  onSave,
  onCancel,
  onRefresh,
}: {
  initial: { name: string; version: number };
  label: string;
  onSave: (input: { name: string; version: number }) => Promise<void>;
  onCancel: () => void;
  onRefresh: () => Promise<unknown>;
}) {
  const [name, setName] = useState(initial.name);
  const [version, setVersion] = useState(initial.version);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <form
      className="w-full space-y-2"
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        const trimmed = name.trim();
        if (!trimmed || trimmed.length > 100) {
          setError(!trimmed ? "名称を入力してください" : "名称は100文字以内で入力してください");
          inputRef.current?.focus();
          return;
        }
        setPending(true);
        setError(null);
        try {
          await onSave({ name: trimmed, version });
        } catch (cause) {
          setError(apiErrorMessage(cause));
          const stale = cause instanceof ApiError && cause.isVersionConflict;
          setConflict(stale);
          if (stale) await onRefresh();
        } finally {
          setPending(false);
        }
      }}
    >
      <label htmlFor={id} className="block text-[13px] font-semibold">
        {label}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={id}
          ref={inputRef}
          value={name}
          autoFocus
          disabled={pending}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !pending) onCancel();
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className={cn(fieldClass, "flex-1 basis-48")}
        />
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? "保存中…" : "保存"}
        </Button>
        <Button type="button" variant="ghost" size="lg" disabled={pending} onClick={onCancel}>
          キャンセル
        </Button>
        {conflict && (
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={pending}
            onClick={() => {
              setName(initial.name);
              setVersion(initial.version);
              setError(null);
              setConflict(false);
            }}
          >
            最新の名称を読み直す
          </Button>
        )}
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
