export default function AdminLoading() {
  return (
    <div className="space-y-6" role="status" aria-label="正在加载后台数据">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="space-y-2">
          <div className="h-7 w-40 animate-pulse rounded-lg bg-muted" />
          <div className="h-4 w-72 animate-pulse rounded-md bg-muted/70" />
        </div>
        <div className="h-8 w-44 animate-pulse rounded-lg bg-muted" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div
            key={idx}
            className="h-32 animate-pulse rounded-2xl border bg-card p-6"
          />
        ))}
      </div>
      <div className="h-96 animate-pulse rounded-2xl border bg-card p-6" />
    </div>
  );
}
