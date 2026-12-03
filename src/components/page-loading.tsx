/** Shown in place of a page's content while it is read from the database. */
export function PageLoading() {
  return (
    <div className="flex flex-col gap-5" aria-busy="true">
      <p className="flex items-center gap-2.5 text-sm text-muted-foreground">
        <span aria-hidden="true" className="size-4 animate-spin rounded-full border-2 border-[#c7d2fe] border-t-primary motion-reduce:animate-none" />
        Loading…
      </p>
      <div aria-hidden="true" className="h-40 animate-pulse rounded-[18px] border bg-card/70 motion-reduce:animate-none" />
    </div>
  );
}
