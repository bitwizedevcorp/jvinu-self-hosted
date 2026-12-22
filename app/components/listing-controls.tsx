import { QUICK_FILTERS, type QuickFilter, type SortKey, type SortState, type ViewMode } from "../lib/storage";
import { ChevronDown, ChevronUpDown, GridIcon, ListIcon, RefreshIcon } from "./icons";

export function ListingControls({
  filter, onFilter, view, onView, sort, onSort, onRefresh, loading,
}: {
  filter: QuickFilter;
  onFilter: (filter: QuickFilter) => void;
  view: ViewMode;
  onView: (mode: ViewMode) => void;
  sort: SortState;
  onSort?: (sort: SortState) => void;
  onRefresh?: () => void;
  loading: boolean;
}) {
  const next = view === "grid" ? "List view" : "Grid view";
  const iconButton = "flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-muted transition hover:bg-surface-sunken hover:text-ink disabled:opacity-50";
  return (
    <div className="ml-auto flex max-w-full items-center gap-0 text-[13px] sm:gap-1 font-medium text-ink-muted">
      <label className={`relative flex items-center gap-1 rounded-lg focus-within:ring-2 focus-within:ring-accent-ring px-2 py-2 hover:bg-surface-sunken ${filter !== "all" ? "bg-accent-soft text-accent-strong" : ""}`}>
        {QUICK_FILTERS.find((item) => item.id === filter)?.label}
        <ChevronDown size={14} />
        <select
          aria-label="Filter objects"
          value={filter}
          onChange={(event) => onFilter(event.target.value as QuickFilter)}
          className="absolute inset-0 w-full cursor-pointer opacity-0"
        >
          {QUICK_FILTERS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      {onSort ? (
        <label className={`relative items-center rounded-lg focus-within:ring-2 focus-within:ring-accent-ring hover:bg-surface-sunken ${view === "grid" ? "flex" : "flex sm:hidden"}`}>
          <span className="flex size-9 items-center justify-center sm:hidden"><ChevronUpDown size={18} /></span>
          <select
            aria-label="Sort files"
            value={`${sort.key}:${sort.dir}`}
            onChange={(event) => {
              const [key, dir] = event.target.value.split(":") as [SortKey, "asc" | "desc"];
              onSort({ key, dir });
            }}
            className="h-9 cursor-pointer rounded-lg bg-transparent px-1 max-sm:absolute max-sm:inset-0 max-sm:w-full max-sm:opacity-0"
          >
            <option value="name:asc">Name A–Z</option>
            <option value="name:desc">Name Z–A</option>
            <option value="modified:desc">Newest first</option>
            <option value="modified:asc">Oldest first</option>
            <option value="size:desc">Largest first</option>
            <option value="size:asc">Smallest first</option>
            <option value="type:asc">Type A–Z</option>
            <option value="type:desc">Type Z–A</option>
          </select>
        </label>
      ) : null}
      <span className="mx-1 h-4 w-px bg-line-strong" />
      {onRefresh ? (
        <button type="button" onClick={onRefresh} disabled={loading} aria-label="Refresh listing" title="Refresh listing" className={iconButton}>
          <RefreshIcon size={16} className={loading ? "animate-spin" : ""} />
        </button>
      ) : null}
      <button type="button" onClick={() => onView(view === "grid" ? "list" : "grid")} aria-label={next} title={next} className={iconButton}>
        {view === "grid" ? <ListIcon size={18} /> : <GridIcon size={17} />}
      </button>
    </div>
  );
}
