"use client";

/**
 * 添加食物的弹窗：三选一来源（最近吃过 / 收藏 / 搜索），
 * 选中后输入克数，实时预览热量，确认写入。
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Search, Star, History, BookOpen } from "lucide-react";
import type { Food } from "@/db/schema";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useReferenceFoodSearch, type ReferenceFood } from "@/lib/reference-food-client";
import { api, ApiError } from "@/lib/api-client";
import type { MealType } from "@/lib/nutrition";

type PickedTarget =
  | {
      kind: "personal";
      food: Food;
      name: string;
      calories: number;
      protein: number;
      carbs: number;
      fat: number;
      servingGrams: number | null;
      servingUnit?: string | null;
    }
  | {
      kind: "reference";
      referenceCode: string;
      name: string;
      calories: number;
      protein: number;
      carbs: number;
      fat: number;
      servingGrams: number | null;
      servingUnit?: string | null;
    };
type Props = {
  date: string;
  mealType: MealType;
  mealLabel: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** 一行食物选项 */ 
function FoodRow({ food, onPick }: { food: Food; onPick: (f: Food) => void }) {
  return (
    <button
      type="button"
      onClick={() => onPick(food)}
      className="flex w-full items-center justify-between rounded-md border p-3 text-left transition-colors hover:bg-muted"
    >
      <div>
        <div className="flex items-center gap-1.5 font-medium">
          {food.isFavorite && (
            <Star className="size-3.5 fill-amber-400 text-amber-400" aria-hidden />
          )}
          {food.name}
        </div>
        <div className="text-xs text-muted-foreground">
          {Math.round(food.calories)} 千卡/100g · 蛋白 {Math.round(food.protein)}g
          {food.servingGrams ? ` · 一份 ${food.servingGrams}g` : ""}
        </div>
      </div>
    </button>
  );
}

export function FoodPicker(props: Props) {
  // 每次打开使用独立组件实例；关闭后的异步回调不能复用下一次录入的状态。
  return props.open ? <FoodPickerForm key={`${props.date}:${props.mealType}`} {...props} /> : null;
}

function FoodPickerForm({ date, mealType, mealLabel, open, onOpenChange }: Props) {
  const router = useRouter();

  // 第一步：选食物（个人库或公共参考库）；第二步：定克数
  const [picked, setPicked] = useState<PickedTarget | null>(null);
  const [grams, setGrams] = useState(100);
  const [saving, setSaving] = useState(false);

  const [saveError, setSaveError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const uncertainRef = useRef(false);
  const active = useRef(true);
  const savingRef = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  // 三个列表的数据源
  const [recents, setRecents] = useState<Food[]>([]);
  const [favorites, setFavorites] = useState<Food[]>([]);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Food[]>([]);
  const [searching, setSearching] = useState(false);

  // 参考库（《中国食物成分表》）的搜索状态
  const [refQ, setRefQ] = useState("");
  const { foods: visibleRefResults, searching: refSearching, error: searchError, retry: retrySearch } = useReferenceFoodSearch(refQ);

  /** 弹窗每次打开时拉取“最近吃过”和“收藏” */
  useEffect(() => {
    if (!open) return;
    api<{ foods: Food[] }>("/api/v1/foods/recents").then((d) => { if (active.current) setRecents(d.foods); }).catch(() => {});
    api<{ foods: Food[] }>("/api/v1/foods?favorite=true")
      .then((d) => { if (active.current) setFavorites(d.foods); })
      .catch(() => {});
  }, [open]);

  /** 搜索输入防抖：停 300ms 才发请求，避免每敲一个字查一次库 */
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (q.trim() === "") return;
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      setSearching(true);
      try {
        const d = await api<{ foods: Food[] }>(
          `/api/v1/foods?q=${encodeURIComponent(q.trim())}`,
        );
        if (active.current) setResults(d.foods);
      } finally {
        if (active.current) setSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer.current);
  }, [q]);

  function pick(f: Food) {
    if (!active.current || savingRef.current || uncertainRef.current) return;
    setPicked({
      kind: "personal",
      food: f,
      name: f.name,
      calories: f.calories,
      protein: f.protein,
      carbs: f.carbs,
      fat: f.fat,
      servingGrams: f.servingGrams,
      servingUnit: "servingUnit" in f ? (f.servingUnit as string | null | undefined) : null,
    });
    // 默认克数：有“一份”定义就用一份，否则 100g
    setGrams(f.servingGrams ?? 100);
  }

  function closeDialog() {
    if (savingRef.current) return;
    active.current = false;
    onOpenChange(false);
    if (uncertainRef.current) router.refresh();
  }

  /** 从参考库选中：直接通过 referenceCode 记录饮食快照，不再向个人食物库克隆副本 */
  function pickReference(r: ReferenceFood) {
    if (!active.current || savingRef.current || uncertainRef.current) return;
    if (r.calories == null) {
      toast.error(`「${r.name}」暂无能量数据，无法直接记餐`);
      return;
    }
    const refServingGrams =
      "servingGrams" in r && typeof r.servingGrams === "number" ? r.servingGrams : null;
    const refServingUnit =
      "servingUnit" in r && typeof r.servingUnit === "string" ? r.servingUnit : null;
    setPicked({
      kind: "reference",
      referenceCode: r.foodCode,
      name: r.name,
      calories: r.calories,
      protein: r.protein ?? 0,
      carbs: r.carbs ?? 0,
      fat: r.fat ?? 0,
      servingGrams: refServingGrams,
      servingUnit: refServingUnit,
    });
    setGrams(refServingGrams ?? 100);
  }

  async function handleSave() {
    if (!active.current || !picked || savingRef.current || uncertainRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError("");
    try {
      const payload =
        picked.kind === "personal"
          ? { date, mealType, foodId: picked.food.id, grams }
          : { date, mealType, referenceCode: picked.referenceCode, grams };
      const { entry } = await api<{ entry: { id: string; name: string; grams: number } }>("/api/v1/meals", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (!entry?.id) throw new Error("保存结果尚未确认");
      if (!active.current) { router.refresh(); return; }
      toast.success(`已记录到${mealLabel}：${entry.name} ${entry.grams}g`);
      savingRef.current = false;
      closeDialog();
      router.refresh();
    } catch (error) {
      if (!active.current) return;
      // 饮食新增没有幂等编号。网络或服务器故障后禁止原地重发，先返回日记核对。
      const unknown = !(error instanceof ApiError && error.status < 500);
      uncertainRef.current = unknown;
      setUncertain(unknown);
      setSaveError(unknown ? "保存结果尚未确认，请关闭并返回日记核对，避免重复记录。" : error.message);
    } finally {
      savingRef.current = false;
      if (active.current) setSaving(false);
    }
  }

  // 搜索词清空时列表立即视为空：渲染期派生，代替在 effect 里清状态
  const visibleResults = q.trim() === "" ? [] : results;

  // 第二步的实时预览：每100g值 × 克数/100
  const preview = picked
    ? {
        calories: Math.round((picked.calories * grams) / 100),
        protein: Math.round((picked.protein * grams) / 10) / 10,
      }
    : null;

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : closeDialog())}>
      <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{picked ? `记入${mealLabel}` : `添加到${mealLabel}`}</DialogTitle>
          <DialogDescription>
            {picked ? "输入克数，确认记录。照片可在餐次区添加。" : "从食物库选择，或搜索"}
          </DialogDescription>
        </DialogHeader>

        {!picked ? (
          <Tabs defaultValue="recents">
            <TabsList className="grid w-full grid-cols-4">
              <TabsTrigger value="recents">
                <History className="size-4" aria-hidden />
                最近
              </TabsTrigger>
              <TabsTrigger value="favorites">
                <Star className="size-4" aria-hidden />
                收藏
              </TabsTrigger>
              <TabsTrigger value="search">
                <Search className="size-4" aria-hidden />
                搜索
              </TabsTrigger>
              <TabsTrigger value="reference">
                <BookOpen className="size-4" aria-hidden />
                参考库
              </TabsTrigger>
            </TabsList>

            <TabsContent value="recents" className="mt-3 space-y-2">
              {recents.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  还没有记录过，去“搜索”或食物库添加吧
                </p>
              )}
              {recents.map((f) => (
                <FoodRow key={f.id} food={f} onPick={pick} />
              ))}
            </TabsContent>

            <TabsContent value="favorites" className="mt-3 space-y-2">
              {favorites.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  在食物库里点星标即可收藏常用食物
                </p>
              )}
              {favorites.map((f) => (
                <FoodRow key={f.id} food={f} onPick={pick} />
              ))}
            </TabsContent>

            <TabsContent value="search" className="mt-3 space-y-2">
              <Input
                autoFocus
                placeholder="搜索食物库名称…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              {searching && (
                <p className="py-4 text-center text-sm text-muted-foreground">搜索中…</p>
              )}
              {!searching && q.trim() !== "" && results.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  没找到，可以去
                  <a href="/foods" className="mx-0.5 underline underline-offset-2">
                    食物库
                  </a>
                  新增
                </p>
              )}
              {visibleResults.map((f) => (
                <FoodRow key={f.id} food={f} onPick={pick} />
              ))}
            </TabsContent>

            <TabsContent value="reference" className="mt-3 space-y-2">
              <Input
                autoFocus
                placeholder="搜索《中国食物成分表》1677 种食物…"
                value={refQ}
                onChange={(e) => setRefQ(e.target.value)}
              />
              {searchError && (
                <p role="alert" className="text-xs text-destructive">{searchError} <button type="button" onClick={retrySearch} className="underline">重试</button></p>
              )}
              {refSearching && (
                <p className="py-4 text-center text-sm text-muted-foreground">搜索中…</p>
              )}
              {!refSearching && !searchError && refQ.trim() !== "" && visibleRefResults.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">参考库里也没有</p>
              )}
              {visibleRefResults.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => pickReference(r)}
                  className="flex w-full items-center justify-between rounded-md border p-3 text-left transition-colors hover:bg-muted"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">{r.name}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {r.category}
                      {r.englishName ? ` · ${r.englishName}` : ""}
                    </div>
                  </div>
                  <div className="shrink-0 pl-2 text-right text-xs tabular-nums text-muted-foreground">
                    {r.calories != null ? (
                      <>
                        <span className="font-medium text-foreground">
                          {Math.round(r.calories)}
                        </span>{" "}
                        千卡/100g
                        <br />
                        蛋白 {r.protein ?? "-"} · 碳水 {r.carbs ?? "-"} · 脂肪 {r.fat ?? "-"}
                      </>
                    ) : (
                      "无能量数据"
                    )}
                  </div>
                </button>
              ))}
              <p className="pt-1 text-center text-[11px] text-muted-foreground">
                选中后直接按克数记入餐次（不污染个人食物库）· 数据：中国食物成分表（第6版）
              </p>
            </TabsContent>
          </Tabs>
        ) : (
          <div className="space-y-4">
            <div className="rounded-lg border p-3">
              <div className="font-medium">{picked.name}</div>
              <div className="text-xs text-muted-foreground">
                {picked.calories} 千卡/100g · 蛋白 {picked.protein}g · 碳水 {picked.carbs}g ·
                脂肪 {picked.fat}g
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex gap-2">
                <Input
                  type="number"
                  min={1}
                  max={5000}
                  value={grams}
                  aria-label="食物克数"
                  disabled={saving || uncertain}
                  onChange={(e) => setGrams(Number(e.target.value) || 0)}
                  className="flex-1"
                  autoFocus
                />
                <span className="flex items-center text-sm text-muted-foreground">克</span>
              </div>
              {/* 常用克数快捷按钮 */}
              <div className="flex flex-wrap gap-2">
                {[...new Set([picked.servingGrams, 50, 100, 150, 200])]
                  .filter((g): g is number => g != null)
                  .map((g) => (
                    <Button
                      key={g}
                      type="button"
                      variant={grams === g ? "default" : "secondary"}
                      size="sm"
                      disabled={saving || uncertain}
                      onClick={() => setGrams(g)}
                    >
                      {g === picked.servingGrams
                        ? picked.servingUnit
                          ? `1${picked.servingUnit}(${g}g)`
                          : `一份(${g}g)`
                        : `${g}g`}
                    </Button>
                  ))}
              </div>
            </div>

            {preview && (
              <p className="text-sm text-muted-foreground">
                约含 <span className="font-semibold text-foreground">{preview.calories}</span>{" "}
                千卡 · 蛋白 {preview.protein}g
              </p>
            )}

            {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}

            <div className="flex gap-2">
              <Button
                variant="outline"
                className="flex-1"
                disabled={saving}
                onClick={() => (uncertain ? closeDialog() : setPicked(null))}
              >
                {uncertain ? "关闭并核对" : "返回重选"}
              </Button>
              <Button
                className="flex-1"
                disabled={saving || uncertain || !picked || grams < 1 || grams > 5000}
                onClick={handleSave}
              >
                {saving ? "保存中…" : "确认记录"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
