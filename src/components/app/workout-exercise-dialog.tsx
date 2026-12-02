"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError } from "@/lib/api-client";
import { withRequestTimeout } from "@/lib/request-timeout";
import {
  workoutExerciseCreateSchema,
  workoutExercisePatchSchema,
  type WorkoutExercise,
  type WorkoutExerciseCreateInput,
} from "@/lib/workouts";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: WorkoutExercise | null;
  onSaved?: (exercise: WorkoutExercise) => void;
};

function ExerciseFormBody({
  editing,
  busy,
  setBusy,
  pendingCreate,
  setPendingCreate,
  onClose,
}: {
  editing: WorkoutExercise | null;
  busy: boolean;
  setBusy: (value: boolean) => void;
  pendingCreate: WorkoutExerciseCreateInput | null;
  setPendingCreate: (value: WorkoutExerciseCreateInput | null) => void;
  onClose: (exercise?: WorkoutExercise) => void;
}) {
  const [name, setName] = useState(editing?.name ?? "");
  const [note, setNote] = useState(editing?.note ?? "");
  const [error, setError] = useState("");
  const busyRef = useRef(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (busyRef.current) return;

    if (editing) {
      const parsed = workoutExercisePatchSchema.safeParse({
        name,
        note: note.trim() ? note : null,
      });
      if (!parsed.success) {
        setError(parsed.error.issues[0]?.message ?? "请检查输入内容");
        return;
      }

      busyRef.current = true;
      setBusy(true);
      setError("");
      try {
        const { exercise } = await withRequestTimeout((signal) =>
          api<{ exercise: WorkoutExercise }>(`/api/v1/workouts/exercises/${editing.id}`, {
            method: "PATCH",
            signal,
            body: JSON.stringify(parsed.data),
          }),
        );
        toast.success(`已更新动作「${exercise.name}」`);
        onClose(exercise);
      } catch (err) {
        setError(err instanceof Error ? err.message : "保存失败，请重试");
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
      return;
    }

    const baseInput = {
      name,
      note: note.trim() ? note : null,
    };
    const parsedBase = workoutExerciseCreateSchema.safeParse(baseInput);
    if (!parsedBase.success) {
      setError(parsedBase.error.issues[0]?.message ?? "请检查输入内容");
      return;
    }

    // 重试同内容新建时沿用原 requestId，避免网络结果未知导致重复建动作。
    const samePending =
      pendingCreate &&
      pendingCreate.name === parsedBase.data.name &&
      pendingCreate.note === parsedBase.data.note;
    const payload: WorkoutExerciseCreateInput = samePending
      ? pendingCreate
      : { ...parsedBase.data, requestId: crypto.randomUUID() };
    setPendingCreate(payload);

    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const { exercise } = await withRequestTimeout((signal) =>
        api<{ exercise: WorkoutExercise }>("/api/v1/workouts/exercises", {
          method: "POST",
          signal,
          body: JSON.stringify(payload),
        }),
      );
      setPendingCreate(null);
      toast.success(`已添加动作「${exercise.name}」`);
      onClose(exercise);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setPendingCreate(null);
      }
      setError(err instanceof Error ? err.message : "添加失败，请重试");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="workout-ex-name">动作名称</Label>
        <Input
          id="workout-ex-name"
          placeholder="例如：杠铃平板卧推、高位下拉、杠铃深蹲"
          maxLength={100}
          required
          autoFocus
          disabled={busy}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (pendingCreate) setPendingCreate(null);
          }}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="workout-ex-note">备注（可选）</Label>
        <Input
          id="workout-ex-note"
          placeholder="例如：杠铃总重 / 单只哑铃 / 固定器械"
          maxLength={255}
          disabled={busy}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            if (pendingCreate) setPendingCreate(null);
          }}
        />
        <p className="text-[11px] text-muted-foreground">
          按自己习惯填重量（如单只哑铃就始终填单只），同一动作前后口径一致即可准确对比容量与新高。
        </p>
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-destructive/25 bg-destructive/8 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="outline" disabled={busy} onClick={() => onClose()}>
          取消
        </Button>
        <Button type="submit" disabled={busy}>
          {busy && <LoaderCircle className="size-3.5 animate-spin" aria-hidden />}
          {editing ? "保存修改" : "添加动作"}
        </Button>
      </div>
    </form>
  );
}

export function WorkoutExerciseDialog({ open, onOpenChange, editing, onSaved }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [pendingCreate, setPendingCreate] = useState<WorkoutExerciseCreateInput | null>(null);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          if (!next) setPendingCreate(null);
          onOpenChange(next);
        }
      }}
    >
      <DialogContent className="sm:max-w-md rounded-3xl p-6">
        <DialogHeader>
          <DialogTitle>{editing ? "编辑训练动作" : "新建训练动作"}</DialogTitle>
          <DialogDescription>
            {editing
              ? "修改动作名称后，历史打卡记录与单动作走势仍保持连续。"
              : "先固定好常练动作，回家补录时点开动作即可编辑重量和组数。"}
          </DialogDescription>
        </DialogHeader>
        <ExerciseFormBody
          key={editing ? `edit-${editing.id}` : `create-${open}`}
          editing={editing}
          busy={busy}
          setBusy={setBusy}
          pendingCreate={pendingCreate}
          setPendingCreate={setPendingCreate}
          onClose={(saved) => {
            onOpenChange(false);
            if (saved) {
              onSaved?.(saved);
              router.refresh();
            }
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
