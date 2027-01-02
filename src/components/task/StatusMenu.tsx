import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown } from "lucide-react";
import { useState } from "react";
import type { TaskStatus } from "@roadmapper/api-contract/models";
import { STATUS_LABEL, TASK_STATUSES } from "@roadmapper/domain/task";
import { StatusDot } from "@roadmapper/ui/task/badges";

// ボードのカードでステータスを変えるメニュー。矢印キーでは選択肢を移るだけで、選んで確定してから移動する。
export function StatusMenu({
  id,
  title,
  status,
  locked,
  onSelect,
  triggerProps,
}: {
  id: string;
  title: string;
  status: TaskStatus;
  // 移動中は開かない。フォーカスを失わないように、disabledにはしない。
  locked: boolean;
  onSelect: (status: TaskStatus) => void;
  // 移動の後にフォーカスを戻すための属性。
  triggerProps?: Record<`data-${string}`, string>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Menu.Root open={open} onOpenChange={(next) => setOpen(next && !locked)}>
      <Menu.Trigger
        {...triggerProps}
        id={id}
        aria-disabled={locked || undefined}
        aria-label={`「${title}」のステータス：${STATUS_LABEL[status]}`}
        className="inline-flex h-7 items-center gap-1 rounded-sm border bg-surface pr-1.5 pl-2 text-xs text-muted-foreground hover:border-border-strong aria-disabled:opacity-50 pointer-coarse:min-h-11"
      >
        {STATUS_LABEL[status]}
        <ChevronDown aria-hidden className="size-3 text-subtle-foreground" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="z-50" align="start" sideOffset={4}>
          <Menu.Popup className="min-w-36 rounded-sm border bg-surface p-1 text-[13px] shadow-[0_8px_24px_#26362e26] outline-none">
            <Menu.RadioGroup
              value={status}
              onValueChange={(value: TaskStatus) => {
                if (value !== status) onSelect(value);
              }}
            >
              {TASK_STATUSES.map((value) => (
                <Menu.RadioItem
                  key={value}
                  value={value}
                  closeOnClick
                  className="flex cursor-pointer items-center gap-2 rounded-[5px] px-2 py-1.5 -outline-offset-2 data-highlighted:bg-surface-subtle pointer-coarse:min-h-11"
                >
                  <StatusDot status={value} />
                  {STATUS_LABEL[value]}
                  <Menu.RadioItemIndicator className="ml-auto flex">
                    <Check aria-hidden className="size-3.5" />
                  </Menu.RadioItemIndicator>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
