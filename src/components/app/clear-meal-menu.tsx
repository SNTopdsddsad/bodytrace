"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Menu } from "@base-ui/react/menu";
import { Ellipsis, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, ApiError } from "@/lib/api-client";
import type { MealType } from "@/lib/nutrition";
import { withRequestTimeout } from "@/lib/request-timeout";

type MealContents = { version: string; entryCount: number; photoCount: number };

export function ClearMealMenu({
  date, mealType, label, version, entryCount, photoCount, disabled,
}: MealContents & { date: string; mealType: MealType; label: string; disabled: boolean }) {
  const router = useRouter();
  const [confirmedMeal, setConfirmedMeal] = useState<MealContents | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [refreshing, startRefresh] = useTransition();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);

  async function submit() {
    if (!confirmedMeal || saving || disabled) return;
    setSaving(true);
    setError("");
    try {
      await withRequestTimeout((signal) => api("/api/v1/meals", {
        method: "DELETE",
        body: JSON.stringify({ date, mealType, version: confirmedMeal.version }),
        signal,
      }));
      toast.success(`已清空${label}`);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status < 500 && cause.status !== 409) {
        setError(cause.message);
        return;
      }
      toast.error(cause instanceof ApiError && cause.status === 409
        ? cause.message : "清空结果待确认，请核对刷新后的餐次记录。");
    } finally {
      setSaving(false);
    }
    setConfirmedMeal(null);
    startRefresh(() => router.refresh());
  }

  if (!entryCount && !photoCount && !confirmedMeal) return null;
  const counts = confirmedMeal && [
    confirmedMeal.entryCount > 0 && `${confirmedMeal.entryCount} 条食物记录`,
    confirmedMeal.photoCount > 0 && `${confirmedMeal.photoCount} 张照片`,
  ].filter(Boolean).join("和");

  return (
    <>
      <Menu.Root>
        <Menu.Trigger ref={menuRef} render={<Button variant="ghost" size="icon-sm" />}
          disabled={disabled || refreshing} aria-label={`${label}更多操作`}>
          <Ellipsis aria-hidden />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner align="end" sideOffset={4} className="z-50">
            <Menu.Popup className="rounded-lg border bg-popover p-1 shadow-md">
              <Menu.Item className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-destructive outline-none data-highlighted:bg-muted"
                onClick={() => {
                  setError("");
                  setConfirmedMeal({ version, entryCount, photoCount });
                }}>
                <Trash2 className="size-4" aria-hidden /> 清空本餐
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <Dialog open={confirmedMeal !== null} onOpenChange={(open) => { if (!open && !saving) setConfirmedMeal(null); }}>
        <DialogContent showCloseButton={false} initialFocus={cancelRef} finalFocus={menuRef}>
          <DialogHeader>
            <DialogTitle>清空 {date} 的{label}？</DialogTitle>
            <DialogDescription>将删除这顿{label}的{counts}。清空后无法恢复。</DialogDescription>
          </DialogHeader>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button ref={cancelRef} variant="outline" disabled={saving} onClick={() => setConfirmedMeal(null)}>取消</Button>
            <Button variant="destructive" disabled={saving || disabled} onClick={() => void submit()}>
              {saving ? "清空中…" : `清空${label}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
