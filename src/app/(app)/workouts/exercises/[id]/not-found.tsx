import Link from "next/link";
import { ArrowLeft, Dumbbell } from "lucide-react";

export default function WorkoutExerciseNotFound() {
  return (
    <div className="mx-auto flex w-full max-w-lg flex-col items-center rounded-3xl border bg-card px-6 py-14 text-center shadow-xs">
      <span className="mb-4 flex size-12 items-center justify-center rounded-full bg-secondary text-primary">
        <Dumbbell className="size-5" aria-hidden />
      </span>
      <h1 className="text-lg font-bold text-foreground">动作不存在</h1>
      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
        这个训练动作可能已被删除，或不属于当前登录账号。
      </p>
      <Link
        href="/workouts"
        className="mt-6 inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90"
      >
        <ArrowLeft className="size-3.5" aria-hidden />
        返回力量训练
      </Link>
    </div>
  );
}
