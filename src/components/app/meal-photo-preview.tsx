"use client";

import { useRef, useState } from "react";
import type { MealPhotoDto } from "@/lib/meal-photo";
import { refreshMealPhotoUrl } from "@/lib/meal-photo-client";

type PreviewProps = {
  photos: MealPhotoDto[];
  index: number;
  label: string;
  onView?: () => void;
  className?: string;
};

export function MealPhotoPreview(props: PreviewProps) {
  const photo = props.photos[props.index];
  const src = props.onView ? photo.thumbUrl : photo.url;
  // 服务端重读或切换日期后即卸载旧图片，迟到的请求不会替换新照片。
  return <PhotoImage key={`${photo.id}:${src}`} {...props} />;
}

function PhotoImage({ photos, index, label, onView, className = "" }: PreviewProps) {
  const photo = photos[index];
  const variant = onView ? "thumbUrl" : "url";
  const [src, setSrc] = useState(photo[variant]);
  const [refreshing, setRefreshing] = useState(false);
  const retried = useRef(false);
  const buttonClass = `${className} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`;

  async function refresh() {
    retried.current = true;
    setRefreshing(true);
    try {
      setSrc(await refreshMealPhotoUrl(photos, photo, variant));
    } catch {
      setSrc(null);
    } finally {
      setRefreshing(false);
    }
  }

  if (!src || refreshing) {
    return (
      <button type="button" disabled={refreshing} aria-busy={refreshing} aria-label={`重试加载${label}`}
        className={`${buttonClass} ${onView ? "text-[10px]" : "min-h-24 w-full text-xs"} flex flex-col items-center justify-center bg-muted text-muted-foreground`}
        onClick={refresh}>
        {refreshing ? "正在重试…" : <><span>加载失败</span><span className="text-primary underline">点击重试</span></>}
      </button>
    );
  }

  const image = (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={onView ? "" : label} loading="lazy" referrerPolicy="no-referrer"
      onError={() => {
        if (retried.current) setSrc(null);
        else void refresh();
      }}
      className={onView ? "size-full object-cover" : "max-h-[55svh] w-full object-contain"} />
  );
  return onView
    ? <button type="button" className={buttonClass} aria-label={`查看${label}`} onClick={onView}>{image}</button>
    : image;
}
