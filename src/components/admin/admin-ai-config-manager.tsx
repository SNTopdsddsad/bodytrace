"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Eye,
  Gauge,
  KeyRound,
  LoaderCircle,
  MessageSquareText,
  Power,
  RotateCcw,
  Save,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  formatAdminDateTime,
  formatApiKeySourceLabel,
} from "@/components/admin/admin-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError } from "@/lib/api-client";
import { RequestTimeoutError, withRequestTimeout } from "@/lib/request-timeout";
import type {
  AdminAiConfigView,
  AiConnectivityProbeResult,
} from "@/services/ai-config";

function parseLimitOverride(
  raw: string,
  max: number,
  label: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  const parsed = Number.parseInt(trimmed, 10);
  if (
    !Number.isFinite(parsed) ||
    parsed < 1 ||
    parsed > max ||
    String(parsed) !== trimmed
  ) {
    return {
      ok: false,
      error: `${label}需为 1 至 ${max} 之间的整数，或留空回退默认档位。`,
    };
  }
  return { ok: true, value: parsed };
}

function formatConfigSourceLabel(source: "db" | "env" | "default"): string {
  switch (source) {
    case "db":
      return "数据库动态覆盖生效中";
    case "env":
      return "服务端 .env 环境变量生效中";
    case "default":
      return "代码内置默认常量生效中";
  }
}

type ProbeTier = "free" | "pro";

function validateOptionalHttpsUrlInput(
  raw: string,
  label: string,
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^https:\/\//i.test(trimmed)) {
    return `${label}必须使用公网 https:// 协议开头（或留空回退默认地址）。`;
  }
  return null;
}

function ProbeResultBanner({
  result,
}: {
  result: AiConnectivityProbeResult | null;
}) {
  if (!result) return null;
  const tierLabel = result.tier === "pro" ? "Pro 模型" : "免费模型";
  if (result.ok) {
    return (
      <div
        role="status"
        className="rounded-xl border border-primary/30 bg-primary/8 p-3 text-xs"
      >
        <div className="flex flex-wrap items-center gap-2 font-medium text-primary">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden />
          <span>{tierLabel}连通性探测通过</span>
          <Badge variant="secondary" className="font-mono text-[10px]">
            {result.latencyMs} ms
          </Badge>
        </div>
        <p className="mt-1 font-mono text-[11px] break-all text-muted-foreground">
          模型：{result.model} · 端点：{result.endpoint}
        </p>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="rounded-xl border border-destructive/35 bg-destructive/8 p-3 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2 font-medium text-destructive">
        <XCircle className="size-4 shrink-0" aria-hidden />
        <span>
          {tierLabel}探测未通过：{result.error}
        </span>
        {result.latencyMs > 0 && (
          <span className="font-mono text-[11px]">({result.latencyMs} ms)</span>
        )}
      </div>
      {result.endpoint && (
        <p className="mt-1 font-mono text-[11px] break-all text-muted-foreground">
          模型：{result.model} · 端点：{result.endpoint}
        </p>
      )}
    </div>
  );
}

export function AdminAiConfigManager({
  initialConfig,
  timeZone,
}: {
  initialConfig: AdminAiConfigView;
  timeZone: string;
}) {
  const router = useRouter();
  const [config, setConfig] = useState<AdminAiConfigView>(initialConfig);

  // 视觉通道表单状态（编辑库内覆盖值；留空表示回退 .env / 默认）
  const [visionBaseUrl, setVisionBaseUrl] = useState(
    initialConfig.visionBaseUrlOverride ?? "",
  );
  const [visionApiKey, setVisionApiKey] = useState("");
  const [clearVisionKey, setClearVisionKey] = useState(false);
  const [visionModel, setVisionModel] = useState(
    initialConfig.visionModelOverride ?? "",
  );
  const [proVisionModel, setProVisionModel] = useState(
    initialConfig.proVisionModelOverride ?? "",
  );
  const [visionEnableThinking, setVisionEnableThinking] = useState(
    initialConfig.visionEnableThinking,
  );

  // 文本通道表单状态
  const [textBaseUrl, setTextBaseUrl] = useState(
    initialConfig.textBaseUrlOverride ?? "",
  );
  const [textApiKey, setTextApiKey] = useState("");
  const [clearTextKey, setClearTextKey] = useState(false);
  const [textModel, setTextModel] = useState(
    initialConfig.textModelOverride ?? "",
  );
  const [proTextModel, setProTextModel] = useState(
    initialConfig.proTextModelOverride ?? "",
  );
  const [enableWebSearch, setEnableWebSearch] = useState(
    initialConfig.enableWebSearch,
  );

  // 动态配额表单状态
  const [freeVisionLimit, setFreeVisionLimit] = useState(
    initialConfig.freeDailyVisionLimitOverride !== null
      ? String(initialConfig.freeDailyVisionLimitOverride)
      : "",
  );
  const [freeTextLimit, setFreeTextLimit] = useState(
    initialConfig.freeDailyTextLimitOverride !== null
      ? String(initialConfig.freeDailyTextLimitOverride)
      : "",
  );
  const [proVisionLimit, setProVisionLimit] = useState(
    initialConfig.proDailyVisionLimitOverride !== null
      ? String(initialConfig.proDailyVisionLimitOverride)
      : "",
  );
  const [proTextLimit, setProTextLimit] = useState(
    initialConfig.proDailyTextLimitOverride !== null
      ? String(initialConfig.proDailyTextLimitOverride)
      : "",
  );
  const [perMinuteLimit, setPerMinuteLimit] = useState(
    initialConfig.perMinuteLimitOverride !== null
      ? String(initialConfig.perMinuteLimitOverride)
      : "",
  );

  // 保存、熔断与连通性探测交互状态
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const saveLockRef = useRef(false);

  const [killSwitchConfirmOpen, setKillSwitchConfirmOpen] = useState(false);
  const [togglingAi, setTogglingAi] = useState(false);
  const toggleLockRef = useRef(false);

  const [probingVisionTier, setProbingVisionTier] = useState<ProbeTier | null>(
    null,
  );
  const [visionProbeResult, setVisionProbeResult] =
    useState<AiConnectivityProbeResult | null>(null);
  const visionProbeLockRef = useRef(false);

  const [probingTextTier, setProbingTextTier] = useState<ProbeTier | null>(
    null,
  );
  const [textProbeResult, setTextProbeResult] =
    useState<AiConnectivityProbeResult | null>(null);
  const textProbeLockRef = useRef(false);

  function syncFormFromConfig(next: AdminAiConfigView) {
    setConfig(next);
    setVisionBaseUrl(next.visionBaseUrlOverride ?? "");
    setVisionApiKey("");
    setClearVisionKey(false);
    setVisionModel(next.visionModelOverride ?? "");
    setProVisionModel(next.proVisionModelOverride ?? "");
    setVisionEnableThinking(next.visionEnableThinking);

    setTextBaseUrl(next.textBaseUrlOverride ?? "");
    setTextApiKey("");
    setClearTextKey(false);
    setTextModel(next.textModelOverride ?? "");
    setProTextModel(next.proTextModelOverride ?? "");
    setEnableWebSearch(next.enableWebSearch);

    setFreeVisionLimit(
      next.freeDailyVisionLimitOverride !== null
        ? String(next.freeDailyVisionLimitOverride)
        : "",
    );
    setFreeTextLimit(
      next.freeDailyTextLimitOverride !== null
        ? String(next.freeDailyTextLimitOverride)
        : "",
    );
    setProVisionLimit(
      next.proDailyVisionLimitOverride !== null
        ? String(next.proDailyVisionLimitOverride)
        : "",
    );
    setProTextLimit(
      next.proDailyTextLimitOverride !== null
        ? String(next.proDailyTextLimitOverride)
        : "",
    );
    setPerMinuteLimit(
      next.perMinuteLimitOverride !== null
        ? String(next.perMinuteLimitOverride)
        : "",
    );
    setVisionProbeResult(null);
    setTextProbeResult(null);
    setSaveError("");
  }

  async function executeToggleAiEnabled(nextEnabled: boolean) {
    if (toggleLockRef.current) return;
    toggleLockRef.current = true;
    setTogglingAi(true);
    try {
      const res = await withRequestTimeout((signal) =>
        api<{ config: AdminAiConfigView }>("/api/v1/admin/ai-config", {
          method: "PUT",
          body: JSON.stringify({ aiEnabled: nextEnabled }),
          signal,
        }),
      );
      setConfig(res.config);
      setKillSwitchConfirmOpen(false);
      toast.success(
        nextEnabled
          ? "已恢复云端托管 AI 服务运行"
          : "已开启全局紧急熔断，所有云端 AI 接口已暂停并返回 503",
      );
      router.refresh();
    } catch (err) {
      toast.error(
        err instanceof RequestTimeoutError
          ? "熔断切换请求超过 15 秒，请刷新页面核对最新状态。"
          : err instanceof ApiError
            ? err.message
            : "切换全局熔断开关失败，请重试。",
      );
    } finally {
      toggleLockRef.current = false;
      setTogglingAi(false);
    }
  }

  async function handleProbe(target: "vision" | "text", tier: ProbeTier) {
    const isVision = target === "vision";
    const lockRef = isVision ? visionProbeLockRef : textProbeLockRef;
    if (lockRef.current) return;

    const rawUrl = isVision ? visionBaseUrl : textBaseUrl;
    const urlErr = validateOptionalHttpsUrlInput(
      rawUrl,
      isVision ? "视觉 Base URL" : "文本 Base URL",
    );
    if (urlErr) {
      const invalidUrlRes: AiConnectivityProbeResult = {
        ok: false,
        target,
        tier,
        endpoint: "",
        model: "",
        latencyMs: 0,
        upstreamStatus: null,
        code: "AI_CONFIG_INVALID_URL",
        error: urlErr,
      };
      if (isVision) setVisionProbeResult(invalidUrlRes);
      else setTextProbeResult(invalidUrlRes);
      return;
    }

    lockRef.current = true;
    if (isVision) {
      setProbingVisionTier(tier);
      setVisionProbeResult(null);
    } else {
      setProbingTextTier(tier);
      setTextProbeResult(null);
    }

    const payload: Record<string, unknown> = { target, tier };
    if (isVision) {
      payload.baseUrl = visionBaseUrl.trim() || null;
      if (clearVisionKey) {
        payload.apiKey = null;
      } else if (visionApiKey.trim()) {
        payload.apiKey = visionApiKey.trim();
      }
      if (clearTextKey) {
        payload.clearCrossChannelDbKey = true;
      }
      payload.model =
        (tier === "pro" ? proVisionModel.trim() : visionModel.trim()) || null;
    } else {
      payload.baseUrl = textBaseUrl.trim() || null;
      if (clearTextKey) {
        payload.apiKey = null;
      } else if (textApiKey.trim()) {
        payload.apiKey = textApiKey.trim();
      }
      if (clearVisionKey) {
        payload.clearCrossChannelDbKey = true;
      }
      payload.model =
        (tier === "pro" ? proTextModel.trim() : textModel.trim()) || null;
      payload.fallbackFreeModel = textModel.trim() || null;
    }

    try {
      const probeRes = await withRequestTimeout(async (signal) => {
        const res = await fetch("/api/v1/admin/ai-config/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal,
        });
        const data = (await res.json().catch(() => null)) as
          | AiConnectivityProbeResult
          | { error?: string; code?: string }
          | null;
        if (data && "ok" in data && typeof data.ok === "boolean") {
          return { ...data, tier };
        }
        return {
          ok: false,
          target,
          tier,
          endpoint: "",
          model: typeof payload.model === "string" ? payload.model : "",
          latencyMs: 0,
          upstreamStatus: res.status,
          code: "AI_PROBE_FAILED",
          error:
            (data && "error" in data && typeof data.error === "string"
              ? data.error
              : null) ?? `探测请求失败（HTTP ${res.status}）`,
        } satisfies AiConnectivityProbeResult;
      });

      if (isVision) setVisionProbeResult(probeRes);
      else setTextProbeResult(probeRes);
    } catch (err) {
      const fallbackErr: AiConnectivityProbeResult = {
        ok: false,
        target,
        tier,
        endpoint: "",
        model: typeof payload.model === "string" ? payload.model : "",
        latencyMs: 0,
        upstreamStatus: null,
        code: "AI_PROBE_FAILED",
        error:
          err instanceof RequestTimeoutError
            ? "探测请求超过 15 秒超时，请检查上游网关可达性。"
            : "网络中断或探测请求异常，请稍后重试。",
      };
      if (isVision) setVisionProbeResult(fallbackErr);
      else setTextProbeResult(fallbackErr);
    } finally {
      lockRef.current = false;
      if (isVision) setProbingVisionTier(null);
      else setProbingTextTier(null);
    }
  }

  async function handleSaveAll(event: React.FormEvent) {
    event.preventDefault();
    if (saveLockRef.current) return;

    const visionUrlErr = validateOptionalHttpsUrlInput(
      visionBaseUrl,
      "视觉 Base URL",
    );
    if (visionUrlErr) return setSaveError(visionUrlErr);

    const textUrlErr = validateOptionalHttpsUrlInput(
      textBaseUrl,
      "文本 Base URL",
    );
    if (textUrlErr) return setSaveError(textUrlErr);

    const fv = parseLimitOverride(
      freeVisionLimit,
      100_000,
      "免费版每日视觉识图上限",
    );
    if (!fv.ok) return setSaveError(fv.error);

    const ft = parseLimitOverride(
      freeTextLimit,
      100_000,
      "免费版每日文本估算上限",
    );
    if (!ft.ok) return setSaveError(ft.error);

    const pv = parseLimitOverride(
      proVisionLimit,
      100_000,
      "Pro 每日视觉识图上限",
    );
    if (!pv.ok) return setSaveError(pv.error);

    const pt = parseLimitOverride(
      proTextLimit,
      100_000,
      "Pro 每日文本估算上限",
    );
    if (!pt.ok) return setSaveError(pt.error);

    const pm = parseLimitOverride(
      perMinuteLimit,
      10_000,
      "单人每分钟突发上限",
    );
    if (!pm.ok) return setSaveError(pm.error);

    const payload: Record<string, unknown> = {
      visionBaseUrl: visionBaseUrl.trim() || null,
      visionModel: visionModel.trim() || null,
      proVisionModel: proVisionModel.trim() || null,
      visionEnableThinking,
      textBaseUrl: textBaseUrl.trim() || null,
      textModel: textModel.trim() || null,
      proTextModel: proTextModel.trim() || null,
      enableWebSearch,
      freeDailyVisionLimit: fv.value,
      freeDailyTextLimit: ft.value,
      proDailyVisionLimit: pv.value,
      proDailyTextLimit: pt.value,
      perMinuteLimit: pm.value,
    };

    if (clearVisionKey) {
      payload.visionApiKey = null;
    } else if (visionApiKey.trim()) {
      payload.visionApiKey = visionApiKey.trim();
    }

    if (clearTextKey) {
      payload.textApiKey = null;
    } else if (textApiKey.trim()) {
      payload.textApiKey = textApiKey.trim();
    }

    saveLockRef.current = true;
    setSaving(true);
    setSaveError("");

    try {
      const res = await withRequestTimeout((signal) =>
        api<{ config: AdminAiConfigView }>("/api/v1/admin/ai-config", {
          method: "PUT",
          body: JSON.stringify(payload),
          signal,
        }),
      );
      syncFormFromConfig(res.config);
      toast.success("云端 AI 动态配置已保存并即时刷新内存缓存");
      router.refresh();
    } catch (err) {
      setSaveError(
        err instanceof RequestTimeoutError
          ? "保存请求超过 15 秒未确认结果，请刷新页面核对最新生效配置。"
          : err instanceof ApiError
            ? err.message
            : "保存云端 AI 配置失败，请检查输入与网络后重试。",
      );
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  }

  const hasDecryptAlert = Boolean(
    config.visionApiKeyDecryptError || config.textApiKeyDecryptError,
  );

  return (
    <div className="space-y-6">
      {/* 密钥解密失败安全降级告警条 */}
      {hasDecryptAlert && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-destructive/40 bg-destructive/8 p-4 text-xs"
        >
          <AlertTriangle
            className="mt-0.5 size-5 shrink-0 text-destructive"
            aria-hidden
          />
          <div className="space-y-1">
            <p className="font-semibold text-destructive">
              检测到数据库加密 API 密钥无法用当前主密钥解密
            </p>
            <p className="leading-5 text-muted-foreground">
              {config.visionApiKeyDecryptError && "视觉通道 "}
              {config.textApiKeyDecryptError && "文本通道 "}
              库内密文解密失败（通常由轮换{" "}
              <code>AI_CONFIG_ENCRYPTION_KEY</code> 或{" "}
              <code>BETTER_AUTH_SECRET</code> 引起），系统已安全降级回退至环境变量。请重新填入新 API Key 保存，或勾选「清空库内密钥」消除此告警。
            </p>
          </div>
        </div>
      )}

      {/* 1. 全局紧急熔断开关卡片 */}
      <Card
        className={
          config.aiEnabled
            ? undefined
            : "border-destructive/45 bg-destructive/[0.03]"
        }
      >
        <CardHeader>
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="flex items-center gap-2">
                  <Power
                    className={
                      config.aiEnabled ? "size-4 text-primary" : "size-4 text-destructive"
                    }
                    aria-hidden
                  />
                  <span>全局云端托管 AI 服务开关</span>
                </CardTitle>
                <Badge variant={config.aiEnabled ? "default" : "destructive"}>
                  {config.aiEnabled ? "服务运行中" : "已全局紧急熔断 (503)"}
                </Badge>
                <Badge variant="outline" className="text-[11px]">
                  {formatConfigSourceLabel(config.configSource)}
                </Badge>
              </div>
              <CardDescription>
                {config.aiEnabled
                  ? "当前客户端拍营养表/配料表识图、文本估算与食物库帮填正常可用。发生上游异常或成本突发时可一键紧急熔断。"
                  : "紧急熔断生效中：/api/v1/ai/* 在扣减用户配额与调用上游前统一拦截返回 503。"}
              </CardDescription>
              {config.updatedAt && (
                <p className="font-mono text-[11px] text-muted-foreground">
                  最近变更：{formatAdminDateTime(config.updatedAt, timeZone)}
                  {config.updatedBy ? ` · 操作人 ${config.updatedBy}` : ""}
                </p>
              )}
            </div>

            {config.aiEnabled ? (
              <Button
                type="button"
                variant="destructive"
                disabled={togglingAi || saving}
                onClick={() => setKillSwitchConfirmOpen(true)}
                className="shrink-0"
              >
                <ShieldAlert className="size-4" aria-hidden />
                <span>开启紧急熔断</span>
              </Button>
            ) : (
              <Button
                type="button"
                disabled={togglingAi || saving}
                onClick={() => void executeToggleAiEnabled(true)}
                className="shrink-0"
              >
                {togglingAi ? (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                ) : (
                  <Power className="size-4" aria-hidden />
                )}
                <span>恢复 AI 服务运行</span>
              </Button>
            )}
          </div>
        </CardHeader>
      </Card>

      {/* 主配置表单（视觉通道 + 文本通道 + 分层配额） */}
      <form onSubmit={handleSaveAll} className="space-y-6">
        <div className="grid gap-6 xl:grid-cols-2">
          {/* 2. 视觉模型配置卡 */}
          <Card>
            <CardHeader className="border-b">
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                <div className="space-y-1">
                  <CardTitle className="flex items-center gap-2">
                    <Eye className="size-4 text-primary" aria-hidden />
                    <span>视觉识图模型通道</span>
                  </CardTitle>
                  <CardDescription>
                    用于包装袋营养成分表与配料表拍照识别（OpenAI Chat Completions 兼容网关）。
                  </CardDescription>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={probingVisionTier !== null || saving}
                    onClick={() => void handleProbe("vision", "free")}
                    className="gap-1 text-xs"
                  >
                    {probingVisionTier === "free" ? (
                      <LoaderCircle
                        className="size-3.5 animate-spin"
                        aria-hidden
                      />
                    ) : (
                      <Activity className="size-3.5 text-primary" aria-hidden />
                    )}
                    <span>探测免费</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={probingVisionTier !== null || saving}
                    onClick={() => void handleProbe("vision", "pro")}
                    className="gap-1 text-xs"
                  >
                    {probingVisionTier === "pro" ? (
                      <LoaderCircle
                        className="size-3.5 animate-spin"
                        aria-hidden
                      />
                    ) : (
                      <Activity className="size-3.5 text-primary" aria-hidden />
                    )}
                    <span>探测 Pro</span>
                  </Button>
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-4">
              <ProbeResultBanner result={visionProbeResult} />

              <div className="space-y-1.5">
                <Label htmlFor="ai-vision-url">
                  Base URL 覆盖（仅允许公网 HTTPS，留空回退默认）
                </Label>
                <Input
                  id="ai-vision-url"
                  type="text"
                  inputMode="url"
                  maxLength={512}
                  disabled={saving}
                  placeholder={`当前生效：${config.visionBaseUrl}`}
                  value={visionBaseUrl}
                  onChange={(e) => {
                    setVisionBaseUrl(e.target.value);
                    if (visionProbeResult) setVisionProbeResult(null);
                  }}
                  className="h-10 font-mono text-xs"
                />
              </div>

              <div className="space-y-2 rounded-xl border bg-muted/25 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <Label
                    htmlFor="ai-vision-key"
                    className="flex items-center gap-1.5 font-medium"
                  >
                    <KeyRound className="size-3.5 text-primary" aria-hidden />
                    <span>视觉 API Key（AES-256-GCM 加密存储）</span>
                  </Label>
                  <Badge
                    variant={
                      config.visionApiKeyConfigured ? "secondary" : "outline"
                    }
                    className="font-mono text-[11px]"
                  >
                    {config.visionApiKeyConfigured
                      ? `${formatApiKeySourceLabel(config.visionApiKeySource)}${
                          config.visionApiKeyMasked
                            ? ` · ${config.visionApiKeyMasked}`
                            : ""
                        }`
                      : "未配置密钥"}
                  </Badge>
                </div>

                <Input
                  id="ai-vision-key"
                  type="password"
                  autoComplete="new-password"
                  maxLength={512}
                  disabled={saving || clearVisionKey}
                  placeholder="留空保持当前密钥不变；输入新明文将加密覆盖落库"
                  value={visionApiKey}
                  onChange={(e) => {
                    setVisionApiKey(e.target.value);
                    if (visionProbeResult) setVisionProbeResult(null);
                  }}
                  className="h-10 font-mono text-xs"
                />

                {(config.visionApiKeySource === "db" ||
                  config.visionApiKeyDecryptError) && (
                  <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={clearVisionKey}
                      disabled={saving}
                      onChange={(e) => {
                        setClearVisionKey(e.target.checked);
                        if (e.target.checked) setVisionApiKey("");
                        if (visionProbeResult) setVisionProbeResult(null);
                      }}
                      className="size-4 rounded border-input accent-primary"
                    />
                    <span>清空数据库视觉密钥（回退使用 .env 环境变量）</span>
                  </label>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="ai-vision-free-model">
                    免费版视觉模型名覆盖
                  </Label>
                  <Input
                    id="ai-vision-free-model"
                    maxLength={128}
                    disabled={saving}
                    placeholder={`当前生效：${config.visionModel}`}
                    value={visionModel}
                    onChange={(e) => {
                      setVisionModel(e.target.value);
                      if (visionProbeResult) setVisionProbeResult(null);
                    }}
                    className="h-10 font-mono text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ai-vision-pro-model">
                    Pro 会员视觉模型名覆盖
                  </Label>
                  <Input
                    id="ai-vision-pro-model"
                    maxLength={128}
                    disabled={saving}
                    placeholder={`当前生效：${config.proVisionModel}`}
                    value={proVisionModel}
                    onChange={(e) => {
                      setProVisionModel(e.target.value);
                      if (visionProbeResult) setVisionProbeResult(null);
                    }}
                    className="h-10 font-mono text-xs"
                  />
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border bg-muted/20 px-3 py-2.5 text-xs">
                <input
                  type="checkbox"
                  checked={visionEnableThinking}
                  disabled={saving}
                  onChange={(e) => setVisionEnableThinking(e.target.checked)}
                  className="size-4 rounded border-input accent-primary"
                />
                <span>
                  启用视觉深度思考链（<code>visionEnableThinking</code>
                  ，默认关闭以保障拍配料表首包速度）
                </span>
              </label>
            </CardContent>
          </Card>

          {/* 3. 文本模型配置卡 */}
          <Card>
            <CardHeader className="border-b">
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                <div className="space-y-1">
                  <CardTitle className="flex items-center gap-2">
                    <MessageSquareText
                      className="size-4 text-primary"
                      aria-hidden
                    />
                    <span>文本估算模型通道</span>
                  </CardTitle>
                  <CardDescription>
                    用于自然语言记餐营养估算与食物库 AI 帮填。探测时按当前表单实时值（含清空回退）验证。
                  </CardDescription>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={probingTextTier !== null || saving}
                    onClick={() => void handleProbe("text", "free")}
                    className="gap-1 text-xs"
                  >
                    {probingTextTier === "free" ? (
                      <LoaderCircle
                        className="size-3.5 animate-spin"
                        aria-hidden
                      />
                    ) : (
                      <Activity className="size-3.5 text-primary" aria-hidden />
                    )}
                    <span>探测免费</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={probingTextTier !== null || saving}
                    onClick={() => void handleProbe("text", "pro")}
                    className="gap-1 text-xs"
                  >
                    {probingTextTier === "pro" ? (
                      <LoaderCircle
                        className="size-3.5 animate-spin"
                        aria-hidden
                      />
                    ) : (
                      <Activity className="size-3.5 text-primary" aria-hidden />
                    )}
                    <span>探测 Pro</span>
                  </Button>
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-4">
              <ProbeResultBanner result={textProbeResult} />

              <div className="space-y-1.5">
                <Label htmlFor="ai-text-url">
                  Base URL 覆盖（仅允许公网 HTTPS，留空回退默认）
                </Label>
                <Input
                  id="ai-text-url"
                  type="text"
                  inputMode="url"
                  maxLength={512}
                  disabled={saving}
                  placeholder={`当前生效：${config.textBaseUrl}`}
                  value={textBaseUrl}
                  onChange={(e) => {
                    setTextBaseUrl(e.target.value);
                    if (textProbeResult) setTextProbeResult(null);
                  }}
                  className="h-10 font-mono text-xs"
                />
              </div>

              <div className="space-y-2 rounded-xl border bg-muted/25 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <Label
                    htmlFor="ai-text-key"
                    className="flex items-center gap-1.5 font-medium"
                  >
                    <KeyRound className="size-3.5 text-primary" aria-hidden />
                    <span>文本 API Key（AES-256-GCM 加密存储）</span>
                  </Label>
                  <Badge
                    variant={
                      config.textApiKeyConfigured ? "secondary" : "outline"
                    }
                    className="font-mono text-[11px]"
                  >
                    {config.textApiKeyConfigured
                      ? `${formatApiKeySourceLabel(config.textApiKeySource)}${
                          config.textApiKeyMasked
                            ? ` · ${config.textApiKeyMasked}`
                            : ""
                        }`
                      : "未配置密钥"}
                  </Badge>
                </div>

                <Input
                  id="ai-text-key"
                  type="password"
                  autoComplete="new-password"
                  maxLength={512}
                  disabled={saving || clearTextKey}
                  placeholder="留空保持当前密钥不变；输入新明文将加密覆盖落库"
                  value={textApiKey}
                  onChange={(e) => {
                    setTextApiKey(e.target.value);
                    if (textProbeResult) setTextProbeResult(null);
                  }}
                  className="h-10 font-mono text-xs"
                />

                {(config.textApiKeySource === "db" ||
                  config.textApiKeyDecryptError) && (
                  <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={clearTextKey}
                      disabled={saving}
                      onChange={(e) => {
                        setClearTextKey(e.target.checked);
                        if (e.target.checked) setTextApiKey("");
                        if (textProbeResult) setTextProbeResult(null);
                      }}
                      className="size-4 rounded border-input accent-primary"
                    />
                    <span>清空数据库文本密钥（回退使用 .env 环境变量）</span>
                  </label>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="ai-text-free-model">免费版文本模型名覆盖</Label>
                  <Input
                    id="ai-text-free-model"
                    maxLength={128}
                    disabled={saving}
                    placeholder={`当前生效：${config.textModel}`}
                    value={textModel}
                    onChange={(e) => {
                      setTextModel(e.target.value);
                      if (textProbeResult) setTextProbeResult(null);
                    }}
                    className="h-10 font-mono text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ai-text-pro-model">
                    Pro 会员文本模型名覆盖
                  </Label>
                  <Input
                    id="ai-text-pro-model"
                    maxLength={128}
                    disabled={saving}
                    placeholder={`当前生效：${config.proTextModel}`}
                    value={proTextModel}
                    onChange={(e) => {
                      setProTextModel(e.target.value);
                      if (textProbeResult) setTextProbeResult(null);
                    }}
                    className="h-10 font-mono text-xs"
                  />
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border bg-muted/20 px-3 py-2.5 text-xs">
                <input
                  type="checkbox"
                  checked={enableWebSearch}
                  disabled={saving}
                  onChange={(e) => setEnableWebSearch(e.target.checked)}
                  className="size-4 rounded border-input accent-primary"
                />
                <span>
                  启用文本估算联网搜索增强（<code>enableWebSearch</code>
                  ，检索品牌食品公开营养数据辅助生成草稿）
                </span>
              </label>
            </CardContent>
          </Card>
        </div>

        {/* 4. 每日分层配额与防刷限流配置卡 */}
        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2">
              <Gauge className="size-4 text-primary" aria-hidden />
              <span>每日分层配额与每分钟防刷限流</span>
            </CardTitle>
            <CardDescription>
              按应用时区自然日 00:00 重置；留空表示回退使用环境变量或默认常量，填入正整数则作为数据库动态覆盖实时生效。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
              <div className="space-y-1.5">
                <Label htmlFor="limit-free-vision" className="text-xs">
                  免费版每日识图（当前 {config.freeDailyVisionLimit}）
                </Label>
                <Input
                  id="limit-free-vision"
                  type="number"
                  min={1}
                  max={100000}
                  disabled={saving}
                  placeholder={`生效：${config.freeDailyVisionLimit}`}
                  value={freeVisionLimit}
                  onChange={(e) => setFreeVisionLimit(e.target.value)}
                  className="h-10 tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="limit-free-text" className="text-xs">
                  免费版每日文本（当前 {config.freeDailyTextLimit}）
                </Label>
                <Input
                  id="limit-free-text"
                  type="number"
                  min={1}
                  max={100000}
                  disabled={saving}
                  placeholder={`生效：${config.freeDailyTextLimit}`}
                  value={freeTextLimit}
                  onChange={(e) => setFreeTextLimit(e.target.value)}
                  className="h-10 tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="limit-pro-vision" className="text-xs">
                  Pro 每日识图（当前 {config.proDailyVisionLimit}）
                </Label>
                <Input
                  id="limit-pro-vision"
                  type="number"
                  min={1}
                  max={100000}
                  disabled={saving}
                  placeholder={`生效：${config.proDailyVisionLimit}`}
                  value={proVisionLimit}
                  onChange={(e) => setProVisionLimit(e.target.value)}
                  className="h-10 tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="limit-pro-text" className="text-xs">
                  Pro 每日文本（当前 {config.proDailyTextLimit}）
                </Label>
                <Input
                  id="limit-pro-text"
                  type="number"
                  min={1}
                  max={100000}
                  disabled={saving}
                  placeholder={`生效：${config.proDailyTextLimit}`}
                  value={proTextLimit}
                  onChange={(e) => setProTextLimit(e.target.value)}
                  className="h-10 tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="limit-per-minute" className="text-xs">
                  每分钟突发上限（当前 {config.perMinuteLimit}）
                </Label>
                <Input
                  id="limit-per-minute"
                  type="number"
                  min={1}
                  max={10000}
                  disabled={saving}
                  placeholder={`生效：${config.perMinuteLimit}`}
                  value={perMinuteLimit}
                  onChange={(e) => setPerMinuteLimit(e.target.value)}
                  className="h-10 tabular-nums"
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {saveError && (
          <p
            role="alert"
            className="rounded-xl border border-destructive/35 bg-destructive/8 px-4 py-3 text-xs leading-5 text-destructive"
          >
            {saveError}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-end gap-3 rounded-2xl border bg-card p-4">
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => syncFormFromConfig(config)}
            className="gap-1.5"
          >
            <RotateCcw className="size-4" aria-hidden />
            <span>还原未保存更改</span>
          </Button>
          <Button type="submit" disabled={saving} className="gap-1.5 px-5">
            {saving ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <Save className="size-4" aria-hidden />
            )}
            <span>保存并热更新 AI 配置</span>
          </Button>
        </div>
      </form>

      {/* 开启全局紧急熔断二次确认弹窗 */}
      <Dialog
        open={killSwitchConfirmOpen}
        onOpenChange={(open) => {
          if (!open && !togglingAi) setKillSwitchConfirmOpen(false);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <ShieldAlert className="size-4" aria-hidden />
              <span>确认立即开启全局 AI 紧急熔断？</span>
            </DialogTitle>
            <DialogDescription>
              开启后，全站所有用户（含 Pro 会员）的云端拍营养表识图、自然语言记餐估算与食物库帮填接口将立即返回{" "}
              <code>503 Service Unavailable</code>（不会扣减用户配额）。你可随时在本页一键恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={togglingAi}
              onClick={() => setKillSwitchConfirmOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={togglingAi}
              onClick={() => void executeToggleAiEnabled(false)}
            >
              {togglingAi && (
                <LoaderCircle className="size-4 animate-spin" aria-hidden />
              )}
              <span>确认立即熔断</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
