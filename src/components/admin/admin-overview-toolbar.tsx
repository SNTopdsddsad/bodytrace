"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const DAY_OPTIONS = [
  { value: 7, label: "近 7 天" },
  { value: 30, label: "近 30 天" },
  { value: 90, label: "近 90 天" },
] as const;

export function AdminOverviewToolbar({ currentDays }: { currentDays: number }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function selectDays(days: number) {
    if (days === currentDays) return;
    startTransition(() => {
      router.push(days === 30 ? "/admin" : `/admin?days=${days}`);
    });
  }

  function handleRefresh() {
    startTransition(() => {
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="group"
        aria-label="趋势时间范围"
        className="inline-flex items-center rounded-xl border bg-muted/60 p-1"
      >
        {DAY_OPTIONS.map((opt) => {
          const active = currentDays === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              disabled={isPending}
              aria-pressed={active}
              onClick={() => selectDays(opt.value)}
              className={cn(
                "rounded-lg px-3 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                active
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={isPending}
        aria-label="刷新总览数据"
        onClick={handleRefresh}
        className="h-8 gap-1.5 text-xs"
      >
        <RefreshCw
          className={cn("size-3.5", isPending && "animate-spin")}
          aria-hidden
        />
        <span>刷新</span>
      </Button>
    </div>
  );
}
