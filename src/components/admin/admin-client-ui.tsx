"use client";

import { useEffect, useRef, useState } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Check, ChevronDown, Copy, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export function CopyTextButton({
  text,
  label = "复制",
  copiedMessage = "已复制到剪贴板",
  size = "icon-xs",
  variant = "ghost",
  showText = false,
  className,
}: {
  text: string;
  label?: string;
  copiedMessage?: string;
  size?: "icon-xs" | "icon-sm" | "xs" | "sm";
  variant?: "ghost" | "outline" | "secondary" | "default";
  showText?: boolean;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success(copiedMessage);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setCopied(false);
      }, 1600);
    } catch {
      toast.error("复制失败，请手动选中复制。");
    }
  }

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      aria-label={label}
      title={label}
      onClick={handleCopy}
      className={cn(showText && "gap-1.5", className)}
    >
      {copied ? (
        <Check className="size-3.5 text-primary" aria-hidden />
      ) : (
        <Copy className="size-3.5" aria-hidden />
      )}
      {showText && <span>{copied ? "已复制" : label}</span>}
    </Button>
  );
}

/**
 * 右侧滑出抽屉（基于 Base UI DialogPrimitive 实现焦点锁定、Esc 关闭与无障碍标题）。
 */
export function AdminSlideDrawer({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/30 backdrop-blur-xs duration-200 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
        <DialogPrimitive.Popup className="fixed inset-y-0 right-0 z-50 flex w-full max-w-xl flex-col border-l bg-popover text-popover-foreground shadow-2xl outline-none duration-200 data-open:animate-in data-open:slide-in-from-right-8 data-closed:animate-out data-closed:slide-out-to-right-8">
          <div className="flex shrink-0 items-start justify-between gap-3 border-b px-5 py-4">
            <div className="min-w-0 space-y-1">
              <DialogPrimitive.Title className="text-base font-semibold tracking-tight">
                {title}
              </DialogPrimitive.Title>
              {description && (
                <DialogPrimitive.Description className="text-xs text-muted-foreground">
                  {description}
                </DialogPrimitive.Description>
              )}
            </div>
            <DialogPrimitive.Close
              render={
                <Button variant="ghost" size="icon-sm" aria-label="关闭详情抽屉" />
              }
            >
              <X className="size-4" aria-hidden />
            </DialogPrimitive.Close>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>

          {footer && (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-muted/40 px-5 py-3.5">
              {footer}
            </div>
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function AdminNativeSelect({
  className,
  children,
  ...props
}: React.ComponentProps<"select">) {
  return (
    <div className="relative">
      <select
        className={cn(
          "h-10 w-full appearance-none rounded-xl border border-input bg-card pr-8 pl-3 text-sm text-foreground transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive dark:bg-input/30",
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}

/**
 * 审计快照 JSON 格式化查看弹窗。
 */
export function AdminJsonDialog({
  open,
  onOpenChange,
  title,
  subtitle,
  payload,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  payload: unknown;
}) {
  const jsonText = JSON.stringify(payload ?? {}, null, 2);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {subtitle && (
            <DialogDescription className="break-all font-mono text-xs">
              {subtitle}
            </DialogDescription>
          )}
        </DialogHeader>
        <div className="max-h-96 overflow-auto rounded-xl border bg-muted/45 p-3">
          <pre className="font-mono text-xs leading-5 break-words whitespace-pre-wrap text-foreground">
            {jsonText}
          </pre>
        </div>
        <DialogFooter showCloseButton>
          <CopyTextButton
            text={jsonText}
            label="复制 JSON"
            copiedMessage="审计 JSON 已复制"
            variant="outline"
            size="sm"
            showText
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
