"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

export function MealPhotoPreview({ src, label, onView, className = "" }: {
  src: string | null;
  label: string;
  onView?: () => void;
  className?: string;
}) {
  const router = useRouter();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [refreshing, startTransition] = useTransition();
  const buttonClass = `${className} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`;

  if (!src || failedSrc === src || refreshing) {
    return (
      <button type="button" disabled={refreshing} aria-busy={refreshing} aria-label={`重试加载${label}`}
        className={`${buttonClass} ${onView ? "text-[10px]" : "min-h-24 w-full text-xs"} flex flex-col items-center justify-center bg-muted text-muted-foreground`}
        onClick={() => startTransition(() => {
          setFailedSrc(null);
          router.refresh();
        })}>
        {refreshing ? "正在重试…" : <><span>加载失败</span><span className="text-primary underline">点击重试</span></>}
      </button>
    );
  }

  const image = (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={onView ? "" : label} loading="lazy" referrerPolicy="no-referrer"
      onError={() => setFailedSrc(src)}
      className={onView ? "size-full object-cover" : "max-h-[55svh] w-full object-contain"} />
  );
  return onView
    ? <button type="button" className={buttonClass} aria-label={`查看${label}`} onClick={onView}>{image}</button>
    : image;
}
