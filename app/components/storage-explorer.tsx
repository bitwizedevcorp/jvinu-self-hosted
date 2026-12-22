"use client";

import { useQueries, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  SCOPE_LABELS,
  formatBytes,
  nodesAt,
  searchBucket,
  sortNodes,
  summarize,
  QUICK_FILTERS,
  matchesFilter,
  type QuickFilter,
  bucketIdOf,
  type Bucket,
  type ProviderId,
  type Scope,
  type SortKey,
  type SortState,
  type StorageNode,
  type ViewMode,
} from "../lib/storage";
import {
  api,
  bucketIdFor,
  connectionToProvider,
  fileNode,
  keyOf,
  metaOf,
  prefixOf,
  folderNode,
  savedNode,
  searchToNodes,
  type SavedItem,
  type OperationItem,
  type DiskStatus,
  type Job,
  type OperationRequest,
  type RemoteConnection,
  type RemoteListing,
  type ShareLink,
} from "../lib/remote";
import { LAKE_LABELS, type LakeRoot, type TableChange } from "../lib/data-types";
import { AddProviderDialog, type ConnectValues } from "./add-provider-dialog";
import { DeleteDialog, DestinationDialog, RenameDialog } from "./operation-dialogs";
import { AccountMenu, type SignedInUser } from "./account-menu";
import { AnalyticsDialog } from "./analytics-dialog";
import { XrayDialog } from "./xray-dialog";
import { HistoryDialog } from "./history-dialog";
import { ConnectionSettingsDialog } from "./connection-settings-dialog";
import { connectionIdOf, keys, useAllListedNodes, useHealth, useListing } from "../lib/queries";
import { useDebounced } from "../lib/use-debounced";
import { JobsTray } from "./jobs-tray";
import { jobOutcome, useJobs, withTableCheck, type JobMeta } from "./use-jobs";
import { DetailPanel } from "./detail-panel";
import { DataPreviewDialog } from "./data-preview-dialog";
import { QuickLook } from "./quick-look";
import { FolderNoteCard, FolderReadme, readmeOf } from "./folder-header";
import { SqlConsole, starterQuery } from "./sql-console";
import { MetadataDialog } from "./metadata-dialog";
import { CompareDialog } from "./compare-dialog";
import { LakeBanner, LakeTableDialog, TableChangeDialog } from "./lake-table";
import { ShareDialog } from "./share-dialog";
import { ZipDialog, type ZipRequest } from "./zip-dialog";
import { SharedLinksView } from "./shared-links-view";
import { FileGrid } from "./file-grid";
import { FileTable } from "./file-table";
import { ActionMenu } from "./action-menu";
import { ItemActions } from "./item-actions";
import { ListingControls } from "./listing-controls";
import { PersonalCloudDialog, HomeCloudIcon } from "./personal-cloud";
import { Sidebar, type FolderTreeModel } from "./sidebar";
import { Wordmark } from "./wordmark";
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronRight,
  ChevronDown,
  MoreIcon,
  DownloadIcon,
  FolderIcon,
  CloseIcon,
  ChartIcon,
  XrayIcon,
  HistoryIcon,
  InfoIcon,
  LockIcon,
  MenuIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  ShareIcon,
  CompareIcon,
  NoteIcon,
  PulseIcon,
  SqlIcon,
  StarIcon,
  UploadIcon,
} from "./icons";
import { profileOf } from "../lib/providers";
import { trimEndOf } from "../lib/trim-end";

/** Platform-correct shortcut hint, without a hydration mismatch. */
const subscribeToNothing = () => () => {};
const readModifier = () => (/Mac|iPhone|iPad/i.test(navigator.userAgent) ? "⌘" : "Ctrl ");
const serverModifier = () => "⌘";

type Location = { scope: Scope; bucketId: string; path: string[] };

/** "on localhost:4577", "in eu-west-1", or "on Azure" when a cloud has no region to show. */
function whereIs(connection: { endpoint?: string; region: string; presetId: string }): string {
  if (connection.endpoint) return `on ${new URL(connection.endpoint).host}`;
  if (connection.region) return `in ${connection.region}`;
  return profileOf(connection.presetId)?.where ?? "";
}

function targetOf(connection: { endpoint?: string; region: string; presetId: string }): string {
  if (connection.endpoint) return new URL(connection.endpoint).host;
  if (connection.region) return connection.region;
  return profileOf(connection.presetId)?.service ?? "the provider";
}

/** ?bucket=<connection>/<bucket>&prefix=a/b/  or  ?view=starred */
function urlFor(location: Location): string {
  const params = new URLSearchParams();
  if (location.scope !== "bucket") params.set("view", location.scope);
  else if (location.bucketId) {
    params.set("bucket", location.bucketId);
    if (location.path.length) params.set("prefix", `${location.path.join("/")}/`);
  }
  const query = params.toString();
  return query ? `?${query}` : window.location.pathname;
}

function parseLocation(search: string): Location | null {
  const params = new URLSearchParams(search);
  const view = params.get("view");
  if (view === "starred" || view === "team" || view === "recent" || view === "shared") {
    return { scope: view, bucketId: "", path: [] };
  }
  const bucketId = params.get("bucket");
  if (!bucketId) return null;
  const prefix = params.get("prefix") ?? "";
  const path = prefix.split("/").filter(Boolean);
  return { scope: "bucket", bucketId, path };
}

/** Stands in for "no bucket" so the view model never branches on undefined. */
const NO_BUCKET: Bucket = { id: "", name: "", title: "", region: "", nodes: [], remote: { connectionId: "" } };

type Dialog =
  | { kind: "rename"; node: StorageNode }
  | { kind: "move" | "copy"; nodes: StorageNode[] }
  | { kind: "delete"; nodes: StorageNode[] }
  | { kind: "metadata"; nodes: StorageNode[] }
  | null;

type UploadItem = { id: string; name: string; size: number; loaded: number; status: "queued" | "uploading" | "done" | "error"; error?: string };

/** A file to upload and where it goes, relative to the current folder ("photos/a.jpg"). */
type PickedFile = { file: File; path: string };

/** Most files one drop or pick may queue; past that, upload folder by folder. */
const MAX_BATCH = 5_000;
/** OS clutter that nobody means to upload. */
const JUNK = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

/** From a file input: plain files, or a picked folder (each file knows its relative path). */
function pickedFromList(list: FileList): PickedFile[] {
  return Array.from(list)
    .filter((file) => !JUNK.has(file.name))
    .map((file) => ({ file, path: file.webkitRelativePath || file.name }));
}

/** From a drop: files and whole folders, walked recursively. */
async function pickedFromDrop(transfer: DataTransfer): Promise<PickedFile[]> {
  const entries = Array.from(transfer.items)
    .map((item) => (item.kind === "file" ? item.webkitGetAsEntry?.() : null))
    .filter((entry): entry is FileSystemEntry => Boolean(entry));
  // No entry API: just the top-level files.
  if (!entries.length) return pickedFromList(transfer.files);

  const out: PickedFile[] = [];
  const walk = async (entry: FileSystemEntry, base: string): Promise<void> => {
    if (out.length > MAX_BATCH || JUNK.has(entry.name)) return;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      out.push({ file, path: base + entry.name });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries hands out a batch at a time; an empty batch means done.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await walk(child, `${base}${entry.name}/`);
    }
  };
  for (const entry of entries) await walk(entry, "");
  return out;
}

const hasFiles = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes("Files");

const NAV_BUTTON =
  "flex size-8 items-center justify-center rounded-lg text-ink-muted transition hover:bg-surface-sunken hover:text-ink disabled:pointer-events-none disabled:opacity-35";

/** Fetches the next page when it scrolls into view; a button for keyboards and slow scrollers. */
function LoadMore({ onLoad }: { onLoad: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const load = useEffectEvent(onLoad);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && load(), {
      rootMargin: "300px",
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className="flex justify-center py-4">
      <button
        type="button"
        onClick={onLoad}
        className="rounded-full border border-line-strong px-4 py-1.5 text-[12.5px] font-medium text-accent-strong transition hover:bg-accent-soft"
      >
        Load more
      </button>
    </div>
  );
}

function UploadTray({
  uploads,
  onCancel,
  onDismiss,
}: {
  uploads: UploadItem[];
  onCancel: (id: string) => void;
  onDismiss: () => void;
}) {
  const active = uploads.filter((item) => item.status === "uploading" || item.status === "queued").length;
  const failed = uploads.filter((item) => item.status === "error").length;
  return (
    <section
      aria-label="Uploads"
      className="material-thick tray-in fixed bottom-5 right-5 z-40 w-[min(340px,calc(100vw-2.5rem))] overflow-hidden rounded-2xl border border-line shadow-pop"
    >
      <header className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <h2 className="flex-1 text-[13px] font-semibold text-ink" aria-live="polite">
          {active ? `Uploading ${active} file${active === 1 ? "" : "s"}…` : failed ? `${failed} upload${failed === 1 ? "" : "s"} failed` : "Uploads complete"}
        </h2>
        {active ? null : (
          <button type="button" onClick={onDismiss} aria-label="Dismiss uploads" className="rounded-full p-1 text-ink-faint hover:bg-surface-sunken hover:text-ink">
            <CloseIcon size={14} />
          </button>
        )}
      </header>
      <ul className="scroll-quiet max-h-60 overflow-y-auto">
        {uploads.map((item) => {
          const percent = item.size ? Math.min(100, Math.round((item.loaded / item.size) * 100)) : item.status === "done" ? 100 : 0;
          return (
            <li key={item.id} className="border-b border-line px-4 py-2.5 last:border-b-0">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink">{item.name}</span>
                <span className="tnum shrink-0 text-[11.5px] text-ink-faint">
                  {item.status === "error" ? "Failed" : item.status === "done" ? formatBytes(item.size) : `${percent}%`}
                </span>
                {item.status === "uploading" || item.status === "queued" ? (
                  <button type="button" onClick={() => onCancel(item.id)} aria-label={`Cancel ${item.name}`} className="rounded-full p-0.5 text-ink-faint hover:text-danger">
                    <CloseIcon size={12} />
                  </button>
                ) : null}
              </div>
              {item.status === "error" ? (
                <p className="mt-1 text-[11.5px] text-danger">{item.error}</p>
              ) : (
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={`${item.name} upload`}>
                  <div
                    className={`h-full rounded-full transition-[width] ${item.status === "done" ? "bg-success" : "bg-accent"}`}
                    style={{ width: `${percent}%` }}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** How often a live folder re-lists. */
const LIVE_INTERVAL_MS = 5_000;

/** The confirm button after a table warning reads "<verb> anyway". */
const TABLE_VERBS: Record<OperationRequest["op"], string> = { delete: "Delete", move: "Move", copy: "Copy", rename: "Rename", metadata: "Update" };

/** `notice`: a server-wide warning shown above everything (a jvinu Home with no domain). */
export function StorageExplorer({ user, home, notice }: { user: SignedInUser; home: boolean; notice?: string | null }) {
  const [scope, setScope] = useState<Scope>("bucket");
  const [bucketId, setBucketId] = useState("");
  const [path, setPath] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [view, setView] = useState<ViewMode>("list");
  const [filter, setFilter] = useState<QuickFilter>("all");
  const [cloudOpen, setCloudOpen] = useState(false);
  const [sort, setSort] = useState<SortState>({ key: "name", dir: "asc" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** Stars, shared links and recent files, saved per user on the server. */
  const queryClient = useQueryClient();
  const itemsQuery = useQuery({ queryKey: keys.items, queryFn: api.items });
  const items = useMemo(() => itemsQuery.data ?? [], [itemsQuery.data]);
  /** Saved items live in the query cache; this writes there, optimistically. */
  const setItems = (update: SavedItem[] | ((current: SavedItem[]) => SavedItem[])) =>
    queryClient.setQueryData<SavedItem[]>(keys.items, (current) =>
      typeof update === "function" ? update(current ?? []) : update,
    );
  /** Live S3 connections. Credentials stay server-side; this is the public view. */
  const connectionsQuery = useQuery({ queryKey: keys.connections, queryFn: api.list });
  const connections = useMemo(() => connectionsQuery.data ?? [], [connectionsQuery.data]);
  const setConnections = (update: (current: RemoteConnection[]) => RemoteConnection[]) =>
    queryClient.setQueryData<RemoteConnection[]>(keys.connections, (current) => update(current ?? []));
  const connectionsLoaded = !connectionsQuery.isPending;
  /** Every object listed so far, from every cached folder level. */
  const remoteNodes = useAllListedNodes();
  /** Position in this tab's history, and how far forward it reaches — drives Back / Forward. */
  const [navIndex, setNavIndex] = useState(0);
  const [navTop, setNavTop] = useState(0);
  /** Expanded levels in the sidebar tree, as "<bucketId>|<prefix>". */
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  /** Last listing call per connection: did it answer, and how fast. */
  const health = useHealth();
  const [addProviderOpen, setAddProviderOpen] = useState(false);
  /** Bulk selection (checkboxes) — separate from the single object in the inspector. */
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const checkAnchor = useRef<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const uploadCancels = useRef(new Map<string, () => void>());
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [navOpen, setNavOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  /** Disk space behind bundled storage, by connection id. */

  /** Background copies, moves, renames and deletes started here (or still running). */
  const { jobs, follow, followById: followJob, dismissFinished } = useJobs(finishJob);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [xrayOpen, setXrayOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  /** The connection whose settings dialog is open. */
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const modifier = useSyncExternalStore(subscribeToNothing, readModifier, serverModifier);

  const searchRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  /** Scrolls the file list; the table and grid render only the rows in view. */
  const listScrollRef = useRef<HTMLDivElement>(null);
  const folderUploadRef = useRef<HTMLInputElement>(null);
  /** Files dragged over the window; a counter because enter/leave fire per child element. */
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  const providers = useMemo(() => connections.map(connectionToProvider), [connections]);

  /** Any connected bucket by id, holding the objects listed from it so far. */
  function resolveBucket(id: string): Bucket {
    const base = providers.flatMap((provider) => provider.buckets).find((item) => item.id === id);
    if (!base) return { ...NO_BUCKET, id };
    return { ...base, nodes: remoteNodes.filter((node) => bucketIdOf(node.id) === id) };
  }

  const baseBucket =
    providers.flatMap((provider) => provider.buckets).find((item) => item.id === bucketId) ?? NO_BUCKET;
  const bucket: Bucket = useMemo(
    () => ({ ...baseBucket, nodes: remoteNodes.filter((node) => bucketIdOf(node.id) === baseBucket.id) }),
    [baseBucket, remoteNodes],
  );
  const hasBucket = baseBucket !== NO_BUCKET;
  const activeConnection = connections.find((connection) => connection.id === bucket.remote.connectionId);

  // Bundled storage's disk: on load, then every minute (and after uploads, below).
  const managedConnections = connections.filter((connection) => connection.managed);
  const diskQueries = useQueries({
    queries: managedConnections.map((connection) => ({
      queryKey: keys.disk(connection.id),
      queryFn: () => api.disk(connection.id),
      refetchInterval: 60_000,
    })),
  });
  const disks: Record<string, DiskStatus> = {};
  managedConnections.forEach((connection, index) => {
    const disk = diskQueries[index]?.data;
    if (disk) disks[connection.id] = disk;
  });
  const refreshDisks = () => queryClient.invalidateQueries({ queryKey: ["disk"] });
  const activeDisk = activeConnection?.managed ? disks[activeConnection.id] : undefined;
  const diskFull = activeDisk?.level === "full";


  const searching = query.trim().length > 0;

  // Saved items → nodes and id sets. An item is shown only while its connection exists.
  const bucketIdByConnection = useMemo(
    () => new Map(connections.map((connection) => [connection.id, bucketIdFor(connection)])),
    [connections],
  );
  const saved = useMemo(() => {
    const nodes = new Map<string, StorageNode>();
    const ids: Record<SavedItem["kind"], string[]> = { star: [], shared: [], recent: [], team: [] };
    for (const item of items) {
      const target = bucketIdByConnection.get(item.connectionId);
      if (!target) continue;
      const node = savedNode(target, item);
      if (!nodes.has(node.id)) nodes.set(node.id, node);
      if (!ids[item.kind].includes(node.id)) ids[item.kind].push(node.id);
    }
    return { nodes, starred: new Set(ids.star), shared: new Set(ids.shared), recent: ids.recent, team: new Set(ids.team) };
  }, [items, bucketIdByConnection]);
  const starred = saved.starred;

  /** The server's answer for the current search: the whole bucket, not just opened folders. */
  const searchConnection = bucket.remote?.connectionId;
  // Typing pauses for a moment before the bucket is scanned.
  const needle = useDebounced(query.trim(), 250);
  const searchQuery = useQuery({
    queryKey: keys.search(searchConnection ?? "", needle),
    queryFn: () => api.search(searchConnection!, needle),
    enabled: scope === "bucket" && Boolean(needle) && Boolean(searchConnection),
  });
  // Only the answer for what's typed now counts; until it arrives, local matches show.
  const settled = needle === query.trim() && Boolean(needle);
  // Built once per answer: selection compares nodes by identity, so they must be stable.
  const searchData = searchQuery.data;
  const searchError = searchQuery.error?.message;
  const foundHere = useMemo(
    () =>
      !settled
        ? null
        : searchData
          ? { nodes: searchToNodes(bucket.id, searchData), total: searchData.total, truncated: searchData.truncated }
          : searchError
            ? { error: searchError }
            : null,
    [settled, searchData, searchError, bucket.id],
  );
  const foundNodes = foundHere && "nodes" in foundHere ? foundHere.nodes : null;

  // Saved items and search hits can lie in folders nobody opened; they're selectable all
  // the same. A freshly listed node wins over a remembered one.
  const lookup = useMemo(
    () => new Map([...saved.nodes.values(), ...(foundNodes ?? []), ...remoteNodes].map((node) => [node.id, node])),
    [saved.nodes, foundNodes, remoteNodes],
  );

  const nodes = useMemo(() => {
    let source: StorageNode[];
    if (scope === "bucket") {
      // The server's results once they arrive; until then, matches among what's loaded.
      source = searching ? (foundNodes ?? searchBucket(bucket, query)) : nodesAt(bucket, path);
    } else if (scope === "recent") {
      source = saved.recent.map((id) => lookup.get(id)).filter((node): node is StorageNode => !!node);
    } else if (scope === "starred") {
      source = [...starred].map((id) => lookup.get(id)).filter((node): node is StorageNode => !!node);
    } else if (scope === "team") {
      source = [...saved.team].map((id) => lookup.get(id)).filter((node): node is StorageNode => !!node);
    } else {
      source = []; // Shared links are listed by their own view
    }

    if (scope !== "bucket" && searching) {
      const needle = query.trim().toLowerCase();
      source = source.filter((node) => node.name.toLowerCase().includes(needle));
    }
    if (filter !== "all") source = source.filter((node) => matchesFilter(node, filter, starred));
    // Recent keeps the order things were opened in; that order is the point of it.
    return scope === "recent" ? source : sortNodes(source, sort);
  }, [scope, searching, bucket, query, path, lookup, starred, sort, filter, foundNodes, saved.recent, saved.team]);

  const selectedNode = selectedId ? (lookup.get(selectedId) ?? null) : null;
  // Keep the last inspected object on screen while the docked inspector collapses.
  const [shownNode, setShownNode] = useState<StorageNode | null>(selectedNode);
  if (selectedNode && selectedNode !== shownNode) setShownNode(selectedNode);
  const starredCount = starred.size;
  /** The folder being shown, for its star. A connection's top isn't a folder that can be starred. */
  const currentFolder = scope === "bucket" && hasBucket && path.length && !searching ? folderNode(bucket.id, `${path.join("/")}/`) : null;
  // Share links this app serves: the sidebar counts the ones that still work.
  const sharesQuery = useQuery({ queryKey: keys.shares, queryFn: api.shares, staleTime: 60_000 });
  const sharedCount = sharesQuery.data?.filter((link) => link.state === "active").length ?? 0;
  const [shareFor, setShareFor] = useState<StorageNode | null>(null);
  const [zipFor, setZipFor] = useState<{ connection: RemoteConnection; request: ZipRequest } | null>(null);
  // Data files and lake tables: the preview, a table's details, and the pause before a
  // change that would break a table.
  const [dataPreview, setDataPreview] = useState<{ connectionId: string; key: string } | null>(null);
  // Space bar on a file: Quick Look, full size.
  const [quickLookId, setQuickLookId] = useState<string | null>(null);
  const [tableFor, setTableFor] = useState<LakeRoot | null>(null);
  const [tablePrompt, setTablePrompt] = useState<{ changes: TableChange[]; verb: string; proceed: () => void } | null>(null);
  // The Delta, Iceberg or Hudi table the open folder is, or sits in.
  const tableConnection = bucket.remote?.connectionId ?? "";
  const tablePrefix = prefixOf(path);
  const tableQuery = useQuery({
    queryKey: ["lake-table", tableConnection, tablePrefix],
    queryFn: () => api.table(tableConnection, tablePrefix),
    enabled: hasBucket && scope === "bucket" && Boolean(tableConnection),
    staleTime: 60_000,
    retry: false,
  });
  const currentTable: LakeRoot | null = hasBucket && scope === "bucket" ? (tableQuery.data?.table ?? null) : null;
  // Writing the open folder's note: which folder, so moving elsewhere closes the editor.
  const [noteEditingFor, setNoteEditingFor] = useState<string | null>(null);
  // The SQL console, with the query it opened with.
  const [sqlStart, setSqlStart] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const folderId = `${tableConnection}|${tablePrefix}`;
  // A listing only knows the level it fetched, so folder sizes aren't guessed at.
  const summary = useMemo(() => summarize(nodes, []), [nodes]);

  /* ---- Live folder: re-list every few seconds and mark what's new -------- */
  const [live, setLive] = useState(false);
  // What appeared, and when, in the folder being watched.
  const [fresh, setFresh] = useState<{ folder: string; at: Map<string, number> }>(() => ({ folder: "", at: new Map() }));

  /* ---- Live bucket listing ------------------------------------------- */
  const mainListing = useListing(bucket.id, path, hasBucket && scope === "bucket");
  const listingKey = hasBucket && scope === "bucket" ? `${bucket.id}|${prefixOf(path)}` : null;
  const listingLoading = Boolean(listingKey) && mainListing.isPending;
  const listing = !listingKey
    ? undefined
    : mainListing.isError
      ? { status: "error" as const, message: mainListing.error.message }
      : mainListing.data
        ? { status: "ok" as const, nextToken: mainListing.hasNextPage ? "more" : undefined }
        : undefined;

  // While live, the open folder re-lists every 5 seconds (not while the tab is hidden), and
  // anything that wasn't there before is marked new.
  useEffect(() => {
    if (!live || !listingKey) return;
    const folder = listingKey;
    const queryKey = keys.listing(bucket.id, prefixOf(path));
    const idsNow = () => {
      const data = queryClient.getQueryData<InfiniteData<RemoteListing>>(queryKey);
      if (!data) return null;
      const ids = new Set<string>();
      for (const page of data.pages) {
        for (const file of page.files) ids.add(`${bucket.id}:${file.key}`);
        for (const prefix of page.folders) ids.add(`${bucket.id}:${prefix.replace(/\/$/, "")}`);
      }
      return ids;
    };
    let known = idsNow();
    const timer = window.setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      await queryClient.refetchQueries({ queryKey, type: "active" });
      const now = idsNow();
      if (!now) return;
      if (!known) {
        known = now;
        return;
      }
      const seen = known;
      const arrived = [...now].filter((id) => !seen.has(id));
      known = new Set([...seen, ...now]);
      if (!arrived.length) return;
      const at = Date.now();
      setFresh((current) => ({
        folder,
        at: new Map([...(current.folder === folder ? current.at : []), ...arrived.map((id) => [id, at] as [string, number])]),
      }));
    }, LIVE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [live, listingKey, bucket.id, path, queryClient]);

  // The highlight fades after a minute.
  const freshCount = fresh.at.size;
  useEffect(() => {
    if (!freshCount) return;
    const timer = window.setInterval(() => {
      setFresh((current) => {
        const cutoff = Date.now() - 60_000;
        const kept = [...current.at].filter(([, at]) => at > cutoff);
        return kept.length === current.at.size ? current : { folder: current.folder, at: new Map(kept) };
      });
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [freshCount]);
  const freshIds = useMemo(() => new Set(live && fresh.folder === listingKey ? fresh.at.keys() : []), [live, fresh, listingKey]);

  function loadMore() {
    if (mainListing.hasNextPage && !mainListing.isFetchingNextPage) void mainListing.fetchNextPage();
  }

  const tree: FolderTreeModel = {
    isExpanded: (targetBucketId, at) => expanded.has(`${targetBucketId}|${prefixOf(at)}`),
    onToggle: (targetBucketId, at) => {
      const key = `${targetBucketId}|${prefixOf(at)}`;
      setExpanded((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    onOpen: (targetBucketId, at) => openFolder(targetBucketId, at),
    onOpenFile: (node) => {
      setNavOpen(false);
      openLocation(node);
    },
    activePath: scope === "bucket" ? path : null,
    selectedId,
  };

  /** A folder's direct children once that level has been listed; undefined while it hasn't. */
  function contentsOf(folder: StorageNode | null): StorageNode[] | undefined {
    if (!folder || folder.kind !== "folder") return undefined;
    const inside = [...folder.path, folder.name];
    if (!queryClient.getQueryData(keys.listing(bucketIdOf(folder.id), prefixOf(inside)))) return undefined;
    return remoteNodes.filter(
      (node) => bucketIdOf(node.id) === bucketIdOf(folder.id) && node.path.join("/") === inside.join("/"),
    );
  }

  // However a folder gets selected (click on ⓘ, arrow keys), list what's in it for the inspector.
  const selectedFolder = selectedNode?.kind === "folder" ? selectedNode : null;
  useListing(
    selectedFolder ? bucketIdOf(selectedFolder.id) : "",
    selectedFolder ? [...selectedFolder.path, selectedFolder.name] : [],
    Boolean(selectedFolder),
  );

  /** Re-list the folder on screen from its first page. */
  function refreshListing() {
    if (!listingKey) return;
    void queryClient.resetQueries({ queryKey: keys.listing(bucket.id, prefixOf(path)) });
  }

  // Restore the last location once the saved connections load.
  const restoreConnections = useEffectEvent((list: RemoteConnection[]) => {
    if (!list.length) return;
    const fromUrl = parseLocation(window.location.search);
    const home: Location = { scope: "bucket", bucketId: bucketIdFor(list[0]), path: [] };
    const location: Location = !fromUrl
      ? home
      : fromUrl.scope !== "bucket"
        ? { ...fromUrl, bucketId: home.bucketId }
        : list.some((connection) => bucketIdFor(connection) === fromUrl.bucketId)
          ? fromUrl
          : home;
    navigate(location, "replace");
  });

  // Back / Forward: the URL is the source of truth for where you are.
  const onPopState = useEffectEvent((event: PopStateEvent) => {
    const location = parseLocation(window.location.search);
    const fallback = connections[0];
    const home: Location = { scope: "bucket", bucketId: fallback ? bucketIdFor(fallback) : "", path: [] };
    applyLocation(
      !location
        ? home
        : location.scope !== "bucket"
          ? // Quick-access views keep whichever bucket was last on screen behind them.
            { ...location, bucketId: bucketId || home.bucketId, path }
          : connections.some((connection) => bucketIdFor(connection) === location.bucketId)
            ? location
            : home,
    );
    const idx = (event.state as { jvinuIdx?: number } | null)?.jvinuIdx;
    setNavIndex(typeof idx === "number" ? idx : 0);
  });

  useEffect(() => {
    const handler = (event: PopStateEvent) => onPopState(event);
    window.addEventListener("popstate", handler);
    return () => window.removeEventListener("popstate", handler);
  }, []);

  // Where to start, once the connections first arrive (the URL may name a deep folder).
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !connectionsQuery.data) return;
    restored.current = true;
    restoreConnections(connectionsQuery.data);
  }, [connectionsQuery.data]);
  // Most likely JVINU_SECRET is missing on the server: say so rather than hang.
  const connectionsError = connectionsQuery.error?.message;

  const crossBucket = scope !== "bucket" || searching;

  useEffect(() => {
    if (creatingFolder) folderInputRef.current?.focus();
  }, [creatingFolder]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Reads the latest state on every key press without re-binding the listener.
  const onWindowKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (cloudOpen || addProviderOpen || dialog || quickLookId || dataPreview || tableFor || tablePrompt || sqlStart !== null || compareOpen) return;
    const target = event.target as HTMLElement | null;
    const typing =
      !!target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
      return;
    }

    if (event.key === "ArrowUp" && (event.metaKey || event.altKey) && !typing) {
      event.preventDefault();
      goUp();
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a" && !typing && nodes.length) {
      event.preventDefault();
      onCheckAll(true);
      return;
    }

    if (event.key === "Escape") {
      if (typing) {
        target?.blur();
        return;
      }
      // One Esc, one dismissal: the drawer, then the bulk selection, then the inspector.
      if (navOpen) {
        setNavOpen(false);
        return;
      }
      if (checked.size) {
        setChecked(new Set());
        return;
      }
      setSelectedId(null);
      return;
    }

    if (typing) return;
    // Only drive the listing from a row or from nowhere in particular — never
    // hijack arrows or Enter while a sidebar control or button has focus.
    const rowId = target?.dataset?.nodeId;
    if (!rowId && target !== document.body) return;

    if (event.key === " ") {
      const node = lookup.get(rowId ?? selectedId ?? "");
      if (!node || node.kind !== "file") return;
      event.preventDefault();
      setSelectedId(node.id);
      setQuickLookId(node.id);
      return;
    }

    if (event.key === "Enter") {
      const node = lookup.get(rowId ?? selectedId ?? "");
      if (!node) return;
      event.preventDefault();
      openNode(node);
      return;
    }

    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (!nodes.length) return;

    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    const current = nodes.findIndex((node) => node.id === (rowId ?? selectedId));
    const next = current === -1 ? (step === 1 ? 0 : nodes.length - 1) : current + step;
    const clamped = Math.max(0, Math.min(nodes.length - 1, next));
    setSelectedId(nodes[clamped].id);
    // Move focus with the selection so the highlighted row is the one that
    // Enter opens, and bring it into view.
    const row = document.querySelector<HTMLElement>(
      `[data-node-id="${CSS.escape(nodes[clamped].id)}"]`,
    );
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  });

  useEffect(() => {
    const handler = (event: KeyboardEvent) => onWindowKeyDown(event);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  /** Put the view somewhere, without touching history. */
  function applyLocation(location: Location) {
    setChecked(new Set());
    checkAnchor.current = null;
    // Reveal the ancestors, leaving the current folder collapsed unless opened explicitly.
    if (location.scope === "bucket" && location.bucketId && location.path.length) {
      setExpanded((current) => {
        const next = new Set(current);
        for (let depth = 0; depth < location.path.length; depth++) {
          next.add(`${location.bucketId}|${prefixOf(location.path.slice(0, depth))}`);
        }
        return next;
      });
    }
    setScope(location.scope);
    setBucketId(location.bucketId);
    setPath(location.path);
    setQuery("");
    setSelectedId(null);
    setCreatingFolder(false);
  }

  /** Every move goes through here, so Back, Forward and reload all know where you were. */
  function navigate(location: Location, mode: "push" | "replace" = "push") {
    applyLocation(location);
    const url = urlFor(location);
    // Re-opening where you already are shouldn't stack duplicate history entries.
    if (mode === "replace" || url === (window.location.search || window.location.pathname)) {
      window.history.replaceState({ jvinuIdx: navIndex }, "", url);
      return;
    }
    const next = navIndex + 1;
    window.history.pushState({ jvinuIdx: next }, "", url);
    setNavIndex(next);
    setNavTop(next);
  }

  function goTo(nextPath: string[]) {
    navigate({ scope: "bucket", bucketId, path: nextPath });
  }

  function goUp() {
    if (scope === "bucket" && path.length) goTo(path.slice(0, -1));
  }

  function openBucket(nextBucketId: string, mode: "push" | "replace" = "push") {
    setNavOpen(false);
    navigate({ scope: "bucket", bucketId: nextBucketId, path: [] }, mode);
  }

  function openFolder(targetBucketId: string, folderPath: string[]) {
    setNavOpen(false);
    navigate({ scope: "bucket", bucketId: targetBucketId, path: folderPath });
  }

  function openScope(nextScope: Exclude<Scope, "bucket">) {
    setNavOpen(false);
    navigate({ scope: nextScope, bucketId, path });
  }

  function openNode(node: StorageNode) {
    if (node.kind !== "folder") {
      setSelectedId(node.id);
      return;
    }
    navigate({ scope: "bucket", bucketId: bucketIdOf(node.id), path: [...node.path, node.name] });
  }

  /** A key in a bucket, from a link: a folder opens, a file is selected in its folder. */
  function openKeyIn(targetBucketId: string, key: string) {
    const parts = key.replace(/\/$/, "").split("/").filter(Boolean);
    if (key.endsWith("/") || !key) navigate({ scope: "bucket", bucketId: targetBucketId, path: parts });
    else {
      navigate({ scope: "bucket", bucketId: targetBucketId, path: parts.slice(0, -1) });
      setSelectedId(`${targetBucketId}:${key}`);
    }
  }

  function openLocation(node: StorageNode) {
    navigate({ scope: "bucket", bucketId: bucketIdOf(node.id), path: node.path });
    setSelectedId(node.id);
  }

  /** Inspect a folder without entering it. */
  function inspectFolder(node: StorageNode) {
    // Selecting it is enough: the inspector's listing query fetches its contents.
    setSelectedId(node.id);
  }

  function changeSort(key: SortKey) {
    setSort((current) =>
      current.key === key
        ? { key, dir: current.dir === "asc" ? "desc" : "asc" }
        : { key, dir: key === "name" || key === "type" ? "asc" : "desc" },
    );
  }

  async function signOut() {
    await api.logout().catch(() => {});
    // A full page load on purpose: it drops all in-memory state, CSRF token included.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/login");
  }

  /* ---- Selection, operations, read-only ------------------------------------------ */

  const readOnly = Boolean(activeConnection?.readOnly);
  const canDrop = scope === "bucket" && hasBucket && !readOnly && !diskFull;

  // A file dropped anywhere else (sidebar, dialogs) would make the browser open it and
  // leave the app; swallow those.
  useEffect(() => {
    const swallow = (event: DragEvent) => {
      if (event.dataTransfer && Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", swallow);
    window.addEventListener("drop", swallow);
    return () => {
      window.removeEventListener("dragover", swallow);
      window.removeEventListener("drop", swallow);
    };
  }, []);

  function onCheck(node: StorageNode, range: boolean) {
    setChecked((current) => {
      const next = new Set(current);
      const anchorIndex = checkAnchor.current ? nodes.findIndex((item) => item.id === checkAnchor.current) : -1;
      const index = nodes.findIndex((item) => item.id === node.id);
      if (range && anchorIndex !== -1 && index !== -1) {
        // Shift-click: everything between the last click and this one takes this one's state.
        const on = !current.has(node.id);
        for (let i = Math.min(anchorIndex, index); i <= Math.max(anchorIndex, index); i++) {
          if (on) next.add(nodes[i].id);
          else next.delete(nodes[i].id);
        }
      } else if (next.has(node.id)) next.delete(node.id);
      else next.add(node.id);
      return next;
    });
    checkAnchor.current = node.id;
  }

  function onCheckAll(all: boolean) {
    setChecked(all ? new Set(nodes.map((node) => node.id)) : new Set());
    checkAnchor.current = null;
  }

  const checkedNodes = nodes.filter((node) => checked.has(node.id));
  const itemsOf = (list: StorageNode[]): OperationItem[] => list.map((node) => ({ key: keyOf(node), kind: node.kind }));

  /**
   * After a change, re-list this bucket from scratch: cheaper than tracking every key.
   * Folders on screen re-list at once; the rest drop their stale copy and list when next shown.
   */
  function invalidateBucket(targetBucketId: string) {
    void queryClient.resetQueries({ queryKey: keys.bucketListings(targetBucketId) });
    void queryClient.invalidateQueries({ queryKey: keys.connectionSearches(connectionIdOf(targetBucketId)) });
    void queryClient.invalidateQueries({ queryKey: ["lake-table", connectionIdOf(targetBucketId)] });
    setChecked(new Set());
  }

  /**
   * Starts the operation as a background job. Quick problems (a name clash, moving a folder
   * into itself) throw with the server's message, so the open dialog can show it; the rest
   * is followed in the jobs tray. One that touches a data-lake table asks first.
   */
  function runOperation(request: OperationRequest, verb: string) {
    const targetBucket = bucket;
    return withTableCheck(
      async (acknowledgeTables) => {
        const job = await api.operation(targetBucket.remote.connectionId, request, acknowledgeTables);
        follow(job, { bucketId: targetBucket.id, verb });
        if (request.op !== "copy" && request.op !== "metadata") setSelectedId(null);
        setChecked(new Set());
      },
      TABLE_VERBS[request.op],
      setTablePrompt,
      setToast,
    );
  }

  /** A copy to another connection started: follow it, and re-list the other side when it ends. */
  function followTransfer(job: Job, targetConnectionId: string) {
    const target = connections.find((connection) => connection.id === targetConnectionId);
    follow(job, { bucketId: target ? bucketIdFor(target) : "", verb: "Copied" });
    setChecked(new Set());
  }

  /** Copies the selection into a folder on another connection, pausing first if that's inside a table. */
  function runTransfer(items: OperationItem[], targetConnectionId: string, destination: string) {
    return withTableCheck(
      async (acknowledgeTables) => {
        const { job } = await api.transfer(bucket.remote.connectionId, { targetConnectionId, items, destination, acknowledgeTables });
        followTransfer(job, targetConnectionId);
      },
      "Copy",
      setTablePrompt,
      setToast,
    );
  }

  /** A job ended: re-list what it touched and say how it went. */
  function finishJob(job: Job, meta: JobMeta | undefined) {
    if (job.op === "share-copy") {
      void queryClient.invalidateQueries({ queryKey: keys.shares });
      const bucketConnection = connections.find((connection) => connection.settings.shareTarget);
      if (bucketConnection) invalidateBucket(bucketIdFor(bucketConnection));
      setToast(
        job.status === "done"
          ? "Copied to the share bucket — the link now serves the copy"
          : `${job.status === "cancelled" ? "Copy cancelled" : (job.error ?? "The copy failed")} — the link serves the original`,
      );
      return;
    }
    const touched = connections.find((connection) => connection.id === job.connectionId);
    invalidateBucket(meta?.bucketId ?? (touched ? bucketIdFor(touched) : ""));
    void queryClient.invalidateQueries({ queryKey: keys.items });
    refreshDisks();
    setToast(jobOutcome(job, meta?.verb));
  }

  function openAction(action: "rename" | "move" | "copy" | "delete" | "metadata", target: StorageNode[]) {
    if (!target.length || readOnly) return;
    if (action === "rename") setDialog({ kind: "rename", node: target[0] });
    else if (action === "delete") setDialog({ kind: "delete", nodes: target });
    else if (action === "metadata") setDialog({ kind: "metadata", nodes: target });
    else setDialog({ kind: action, nodes: target });
  }

  async function toggleReadOnly(id: ProviderId) {
    const connection = connections.find((item) => item.id === id);
    if (!connection) return;
    try {
      const updated = await api.update(id, { readOnly: !connection.readOnly });
      setConnections((current) => current.map((item) => (item.id === id ? updated : item)));
      setToast(updated.readOnly ? `${updated.name} is now read-only` : `Changes allowed on ${updated.name}`);
    } catch (error) {
      setToast((error as Error).message);
    }
  }

  /** Throws with a readable message; the dialog shows it and stays open. */
  async function connectProvider(values: ConnectValues) {
    // The dialog already speaks the server's field names for the chosen cloud.
    const { readOnly: readOnlyFlag, providerEncryption, encrypt, encryptNames, ...fields } = values;
    const connection = await api.create({
      ...fields,
      readOnly: readOnlyFlag === "true",
      providerEncryption: providerEncryption === "true",
      encrypt: encrypt === "true",
      encryptNames: encryptNames !== "false",
    });
    setConnections((current) => [...current, connection]);
    setAddProviderOpen(false);
    // From the empty "nothing connected" screen there's nothing worth going Back to.
    openBucket(bucketIdFor(connection), hasBucket ? "push" : "replace");
    setToast(`${connection.name} connected — ${connection.bucket} ${whereIs(connection)}`);
  }

  function leaveIfShowing(target: { buckets: { id: string }[] }, remaining: { buckets: { id: string }[] }[]) {
    if (!target.buckets.some((item) => item.id === bucketId)) return;
    const fallback = remaining.flatMap((provider) => provider.buckets)[0];
    navigate({ scope: "bucket", bucketId: fallback ? fallback.id : "", path: [] }, "replace");
  }

  function deleteProvider(id: ProviderId) {
    const target = providers.find((provider) => provider.id === id);
    if (!target) return;
    const remaining = providers.filter((provider) => provider.id !== id);

    api
      .remove(id)
      .then(() => {
        setConnections((current) => current.filter((connection) => connection.id !== id));
        queryClient.removeQueries({ queryKey: keys.bucketListings(bucketIdFor(target as unknown as RemoteConnection)) });
        queryClient.removeQueries({ queryKey: keys.connectionSearches(id) });
        leaveIfShowing(target, remaining);
        setToast(`${target.name} disconnected — its keys were removed from this browser`);
      })
      .catch((error: Error) => setToast(error.message));
  }

  /** The connection and key a node belongs to, for saving it. */
  function addressOf(node: StorageNode) {
    const owner = connections.find((connection) => bucketIdFor(connection) === bucketIdOf(node.id));
    return owner ? { connectionId: owner.id, key: keyOf(node), owner } : null;
  }

  /**
   * Save or forget an item: on screen at once, on the server in the background — and
   * put back if the server refuses.
   */
  function saveItem(kind: SavedItem["kind"], node: StorageNode, on: boolean, extra: Partial<SavedItem["meta"]> = {}) {
    const address = addressOf(node);
    if (!address) return;
    const { connectionId, key } = address;
    const same = (item: SavedItem) => item.kind === kind && item.connectionId === connectionId && item.key === key;
    const before = items;
    const item: SavedItem = { kind, connectionId, key, meta: { ...metaOf(node), ...extra }, at: new Date().toISOString() };
    setItems((current) => (on ? [item, ...current.filter((other) => !same(other))] : current.filter((other) => !same(other))));
    api.setItem({ kind, connectionId, key, on, meta: item.meta }).catch(() => {
      setItems(before);
      setToast(on ? "Couldn't save that — try again" : "Couldn't remove that — try again");
    });
  }

  function toggleStar(id: string) {
    const node = lookup.get(id);
    if (node) saveItem("star", node, !starred.has(id));
  }

  function toggleTeamPin(id: string) {
    const node = lookup.get(id);
    if (!node) return;
    const on = !saved.team.has(id);
    saveItem("team", node, on);
    setToast(on ? `Pinned “${node.name}” for the team` : `Unpinned “${node.name}”`);
  }

  function openShare(id: string) {
    const node = lookup.get(id);
    if (node && addressOf(node)) setShareFor(node);
  }

  /** One download for several files or folders, from one connection. */
  function openZip(targets: StorageNode[]) {
    const owners = targets.map((node) => addressOf(node)?.owner);
    const owner = owners[0];
    if (!owner || owners.some((item) => item?.id !== owner.id)) {
      setToast("Choose files from one connection at a time to zip them");
      return;
    }
    const items = targets.map((node) => ({ key: keyOf(node), kind: node.kind }));
    // Paths in the archive start at the folder everything was picked in.
    const parentOf = (key: string) => key.slice(0, key.replace(/\/$/, "").lastIndexOf("/") + 1);
    let base = parentOf(items[0].key);
    for (const item of items) while (!item.key.startsWith(base)) base = parentOf(base);
    const single = targets.length === 1 ? targets[0].name : null;
    const folderName = base ? base.replace(/\/$/, "").split("/").pop()! : owner.bucket.split("/").filter(Boolean).pop() || owner.name;
    setZipFor({ connection: owner, request: { items, base, name: single ?? folderName } });
  }

  /** A shared file or folder, shown where it is. */
  function revealLink(link: ShareLink) {
    const target = bucketIdByConnection.get(link.connectionId);
    if (!target) {
      setToast("That link's connection has been removed");
      return;
    }
    if (link.key.endsWith("/")) return openLocation(folderNode(target, link.key));
    openLocation(fileNode(target, { key: link.key, size: link.size ?? 0, lastModified: null, etag: null, storageClass: null }));
  }

  // A file that stays open in the inspector for a moment counts as recently opened —
  // arrowing past it doesn't.
  const recordRecent = useEffectEvent((node: StorageNode) => saveItem("recent", node, true));
  useEffect(() => {
    if (!selectedId) return;
    const node = lookup.get(selectedId);
    if (!node || node.kind !== "file") return;
    const timer = window.setTimeout(() => recordRecent(node), 1200);
    return () => window.clearTimeout(timer);
    // Only a change of selection restarts the clock.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  function handleUpload(list: PickedFile[], acknowledgeTables = false) {
    if (!list.length || readOnly) return;
    if (currentTable && !acknowledgeTables) {
      const name = currentTable.root.replace(/\/$/, "").split("/").pop() || "/";
      setTablePrompt({
        changes: [
          {
            key: prefixOf(path),
            table: currentTable,
            relation: "into",
            message: `This folder is inside the ${LAKE_LABELS[currentTable.format]} “${name}”. Files added here aren't part of the table, and the next VACUUM may delete them.`,
          },
        ],
        verb: "Upload",
        proceed: () => handleUpload(list, true),
      });
      return;
    }
    if (diskFull) {
      setToast(`${activeConnection?.name ?? "This storage"} is full — free up space to upload`);
      return;
    }
    if (list.length > MAX_BATCH) {
      setToast(`That's over ${MAX_BATCH.toLocaleString("en-US")} files — upload it a folder at a time`);
      return;
    }
    const target = bucket;
    const at = path;
    const batch = list.map(({ file, path: relative }, index) => ({
      file,
      relative,
      item: {
        id: `${Date.now()}-${index}-${relative}`,
        name: relative,
        size: file.size,
        loaded: 0,
        status: "queued" as UploadItem["status"],
      },
    }));
    setScope("bucket");
    setQuery("");
    setUploads((current) => [...current.filter((item) => item.status === "uploading" || item.status === "queued"), ...batch.map((b) => b.item)]);

    const patch = (id: string, change: Partial<UploadItem>) =>
      setUploads((current) => current.map((item) => (item.id === id ? { ...item, ...change } : item)));

    // Three at a time: enough to fill the pipe without starving the page.
    let next = 0;
    const worker = async () => {
      while (next < batch.length) {
        const { file, relative, item } = batch[next++];
        patch(item.id, { status: "uploading" });
        const transfer = api.upload(
          target.remote.connectionId,
          `${prefixOf(at)}${relative}`,
          file,
          (loaded) => patch(item.id, { loaded }),
          acknowledgeTables,
        );
        uploadCancels.current.set(item.id, transfer.cancel);
        try {
          await transfer.done;
          patch(item.id, { status: "done", loaded: file.size });
        } catch (error) {
          patch(item.id, { status: "error", error: (error as Error).message });
        } finally {
          uploadCancels.current.delete(item.id);
        }
      }
    };
    void Promise.all([worker(), worker(), worker()]).then(() => {
      refreshDisks();
      // The server noted each upload as recent.
      void queryClient.invalidateQueries({ queryKey: keys.items });
      void queryClient.invalidateQueries({ queryKey: keys.connectionSearches(target.remote.connectionId) });
      // This folder and any it gained below — dropped folders land as subfolders.
      const under = prefixOf(at);
      void queryClient.invalidateQueries({
        predicate: (cached) =>
          cached.queryKey[0] === "listing" && cached.queryKey[1] === target.id && String(cached.queryKey[2]).startsWith(under),
      });
    });
  }

  function commitFolder() {
    const name = trimEndOf(folderName.trim(), "/");
    if (!name) {
      setCreatingFolder(false);
      return;
    }
    setFolderName("");
    setCreatingFolder(false);

    api
        .folder(bucket.remote.connectionId, prefixOf(path), name)
        .then(() => {
          refreshListing();
          setToast(`Folder “${name}” created`);
        })
        .catch((error: Error) => setToast(`Couldn't create the folder — ${error.message}`));
  }

  const connectionHealth = activeConnection ? health[activeConnection.id] : undefined;
  const bucketTitle = activeConnection?.managed ? activeConnection.name : bucket.title;
  const heading = scope !== "bucket" ? SCOPE_LABELS[scope] : searching ? bucketTitle : path.at(-1) ?? bucketTitle;

  function startSql() {
    const warning = currentTable
      ? `-- This folder is a ${LAKE_LABELS[currentTable.format]}: its data files include older versions of the table,\n-- so totals here may not match what Spark or Databricks report.\n`
      : "";
    setSqlStart(warning + starterQuery(tablePrefix, nodes));
  }

  const navigationButton = (
    <button
      type="button"
      onClick={() => setNavOpen(true)}
      aria-label="Open navigation"
      className="flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-sunken lg:hidden"
    >
      <MenuIcon size={18} />
    </button>
  );

  const sidebar = providers.length > 0 && (
    <Sidebar
      home={home}
      onPersonalCloud={() => setCloudOpen(true)}
      providers={providers}
      onAddProvider={() => setAddProviderOpen(true)}
      onDeleteProvider={deleteProvider}
      scope={scope}
      onScopeChange={openScope}
      activeBucketId={bucketId}
      onBucketSelect={openBucket}
      starredCount={starredCount}
      teamCount={saved.team.size}
      sharedCount={sharedCount}
      user={user}
      onSignOut={signOut}
      onToggleReadOnly={toggleReadOnly}
      onOpenSettings={(id) => setSettingsFor(id)}
      tree={tree}
      disks={disks}
    />
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      {notice ? (
        <p role="alert" className="shrink-0 border-b border-warning/40 bg-warning/10 px-4 py-2 text-center text-[12.5px] text-ink">
          {notice}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 overflow-hidden">
      {cloudOpen ? (
        <PersonalCloudDialog
          home={home}
          admin={user.role === "admin"}
          locations={connections
            .filter((connection) => connection.managed && connection.presetId === "garage" && ["photos", "documents"].includes(connection.bucket))
            .map((connection) => ({ id: bucketIdFor(connection), name: connection.name }))}
          onOpen={(id) => {
            setFilter("all");
            openBucket(id);
          }}
          onClose={() => setCloudOpen(false)}
        />
      ) : null}
      {sidebar && <div className="hidden lg:block">{sidebar}</div>}

      {/* Mobile navigation drawer */}
      {navOpen && sidebar ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setNavOpen(false)}
            className="fade-in absolute inset-0 bg-black/25 backdrop-blur-[3px]"
          />
          <div className="drawer-in absolute inset-y-0 left-0 shadow-pop">{sidebar}</div>
        </div>
      ) : null}

      <main
        className={`workspace relative flex min-w-0 flex-1 flex-col gap-3 bg-surface-raised sm:gap-5 ${
          sidebar ? "px-3 py-4 sm:px-6 sm:py-5 lg:my-3 lg:mr-3 lg:rounded-[26px] lg:shadow-[0_6px_32px_rgb(var(--shadow-color)/0.08)] lg:ring-1 lg:ring-white/40 lg:dark:ring-white/10" : ""
        }`}
        onDragEnter={(event) => {
          if (!hasFiles(event) || !canDrop) return;
          event.preventDefault();
          dragDepth.current += 1;
          setDragging(true);
        }}
        onDragOver={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = canDrop ? "copy" : "none";
        }}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (!dragDepth.current) setDragging(false);
        }}
        onDrop={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          if (!canDrop) {
            setToast(
              readOnly
                ? `${activeConnection?.name ?? "This connection"} is read-only`
                : diskFull
                  ? "Storage is full — free up space to upload"
                  : "Open a bucket to upload into it",
            );
            return;
          }
          void pickedFromDrop(event.dataTransfer).then(handleUpload, () =>
            setToast("Couldn't read what was dropped — use Upload or its folder menu"),
          );
        }}
      >
        {dragging ? (
          <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-3xl border-2 border-dashed border-accent bg-accent-soft/80 backdrop-blur-[2px]">
            <div className="text-center">
              <UploadIcon size={30} className="mx-auto text-accent-strong" />
              <p className="mt-2 text-[16px] font-semibold text-ink">Drop to upload</p>
              <p className="mt-0.5 text-[13px] text-ink-muted">
                Files and folders go into {[bucket.title, ...path].join(" / ")}
              </p>
            </div>
          </div>
        ) : null}
        {providers.length === 0 && !connectionsLoaded ? (
          <div className="flex flex-1 items-center justify-center" role="status">
            <RefreshIcon size={22} className="animate-spin text-ink-faint" />
            <span className="sr-only">Loading saved connections…</span>
          </div>
        ) : providers.length === 0 ? (
          <div className="relative isolate flex min-h-0 flex-1 flex-col overflow-hidden">
            <div aria-hidden="true" className="lake-view absolute inset-x-0 bottom-0 -z-10 h-[55%] [mask-image:linear-gradient(transparent,black_52%)]" />
            <header className="flex items-center justify-between gap-4 px-5 pt-4 sm:px-10 sm:pt-6">
              <Wordmark className="text-2xl sm:text-[28px]" />
              <AccountMenu inHeader user={user} onSignOut={signOut} />
            </header>
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-6 overflow-y-auto px-4 pt-6 pb-[33dvh] text-center">
              <div>
                <h1 className="text-balance font-display text-2xl font-semibold tracking-[-0.04em] text-ink sm:text-[32px]">
                  {home ? "Your personal cloud" : "Add your storage"}
                </h1>
                <p className="mx-auto mt-3 max-w-[42ch] text-[15px] leading-relaxed text-ink-muted">
                  {home ? "Photos and Documents will appear when Home storage is ready." : user.role === "admin"
                    ? "Connect an existing bucket or drive, or use your own server as a personal cloud."
                    : "Ask an admin of this server to connect storage."}
                </p>
              </div>
              <div className="flex flex-col justify-center gap-3 sm:flex-row">
                {user.role === "admin" ? (
                  <button
                    type="button"
                    onClick={() => setAddProviderOpen(true)}
                    className="primary-action inline-flex items-center justify-center gap-2 rounded-2xl bg-action px-5 py-3 text-sm font-semibold text-on-action transition hover:bg-action-hover"
                  >
                    <PlusIcon /> Connect provider
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setCloudOpen(true)}
                  className="inline-flex items-center justify-center gap-2 rounded-2xl border border-line bg-surface-raised px-5 py-3 text-sm font-semibold text-accent-strong shadow-card transition hover:bg-canvas"
                >
                  <HomeCloudIcon size={19} /> {home ? "View jvinu Home" : "Set up personal cloud"}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
          <div className="flex h-10 shrink-0 items-center gap-1 sm:gap-3">
            {navigationButton}
            <div className="relative flex min-w-0 flex-1 items-center sm:max-w-[480px] max-sm:focus-within:absolute max-sm:focus-within:inset-x-3 max-sm:focus-within:rounded-xl max-sm:focus-within:z-20 max-sm:focus-within:bg-surface-raised">
              <SearchIcon size={17} className="pointer-events-none absolute left-2 text-ink-faint sm:left-3.5" />
              <input
                ref={searchRef}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSelectedId(null);
                  onCheckAll(false);
                }}
                type="search"
                placeholder="Search"
                aria-label={scope === "bucket" ? `Search ${bucket.name} by name, prefix, or type` : `Search ${SCOPE_LABELS[scope].toLowerCase()} by name`}
                className="h-10 w-full rounded-2xl border border-line bg-surface-raised/70 pl-8 dark:bg-canvas/55 pr-8 text-sm text-ink outline-none transition placeholder:text-ink-faint placeholder-shown:pr-1 focus:border-accent focus:ring-2 focus:ring-accent-ring sm:pl-10 sm:placeholder-shown:pr-14 [&::-webkit-search-cancel-button]:hidden"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    onCheckAll(false);
                  }}
                  aria-label="Clear search"
                  className="absolute right-1 flex size-7 items-center justify-center rounded-full text-ink-faint hover:bg-surface-sunken hover:text-ink"
                >
                  <CloseIcon size={16} />
                </button>
              ) : (
                <kbd className="pointer-events-none absolute right-3 hidden font-sans text-xs font-medium text-ink-faint sm:block">
                  {modifier}K
                </kbd>
              )}
            </div>

            {scope === "bucket" && hasBucket && activeConnection ? (
              <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-3">
                <ActionMenu
                  label="Tools"
                  trigger={<><span className="hidden sm:inline">Tools</span><ChevronDown size={14} className="hidden sm:block" /><MoreIcon size={18} className="sm:hidden" /></>}
                  className="flex h-9 items-center gap-1.5 rounded-xl px-2 text-[13.5px] font-medium text-ink hover:bg-surface-sunken aria-expanded:bg-surface-sunken sm:px-3"
                  actions={[
                    { label: "Analytics", icon: <ChartIcon />, title: "Size, cost and usage", run: () => setAnalyticsOpen(true) },
                    { label: "X-Ray", icon: <XrayIcon />, title: "Find waste, public files and leaked secrets", run: () => setXrayOpen(true) },
                    { label: "Query with SQL", icon: <SqlIcon />, run: startSql },
                    { label: "Compare folders", icon: <CompareIcon />, run: () => setCompareOpen(true) },
                    { label: live ? "Stop watching" : "Watch live", icon: <PulseIcon />, separate: true, title: "Refresh this folder every five seconds", run: () => setLive(!live) },
                    { label: "Folder note", icon: <NoteIcon />, run: () => {
                      setQuery("");
                      setNoteEditingFor(folderId);
                    } },
                    { label: "History", icon: <HistoryIcon />, run: () => setHistoryOpen(true) },
                  ]}
                />
                {!readOnly ? (
                  <div className="primary-action flex items-center rounded-2xl bg-action text-on-action">
                    <input
                      ref={uploadRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(event) => {
                        if (event.target.files) handleUpload(pickedFromList(event.target.files));
                        event.target.value = "";
                      }}
                    />
                    <input
                      ref={folderUploadRef}
                      type="file"
                      className="hidden"
                      {...{ webkitdirectory: "" }}
                      onChange={(event) => {
                        if (event.target.files) handleUpload(pickedFromList(event.target.files));
                        event.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => uploadRef.current?.click()}
                      disabled={diskFull}
                      title={diskFull ? "Storage is full" : "Upload files"}
                      className="flex h-10 items-center gap-1.5 rounded-l-2xl pl-4 pr-3 text-[13.5px] font-semibold transition-colors hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <UploadIcon size={16} className="hidden sm:block" />
                      Upload
                    </button>
                    <span className="h-4 w-px bg-on-action/30" />
                    <ActionMenu
                      label="Upload folder or create a folder"
                      trigger={<ChevronDown size={15} />}
                      className="flex h-10 w-9 items-center justify-center rounded-r-2xl pr-1 transition-colors hover:bg-white/15 aria-expanded:bg-white/20"
                      actions={[
                        { label: "Upload folder", icon: <UploadIcon />, disabled: diskFull, run: () => folderUploadRef.current?.click() },
                        { label: "New folder", icon: <PlusIcon />, run: () => {
                          setQuery("");
                          setFilter("all");
                          setCreatingFolder(true);
                        } },
                      ]}
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <div className="flex min-w-0 max-w-full flex-auto items-center gap-2 sm:basis-40">
              {navTop > 0 || (scope === "bucket" && path.length > 0) ? (
                <div className="flex shrink-0 items-center" role="group" aria-label="History">
                  {navTop > 0 ? (
                    <>
                      <button type="button" onClick={() => window.history.back()} disabled={navIndex === 0} title="Back" aria-label="Back" className={NAV_BUTTON}>
                        <ArrowLeftIcon />
                      </button>
                      <button type="button" onClick={() => window.history.forward()} disabled={navIndex >= navTop} title="Forward" aria-label="Forward" className={NAV_BUTTON}>
                        <ArrowLeftIcon className="rotate-180" />
                      </button>
                    </>
                  ) : null}
                  {scope === "bucket" && path.length ? (
                    <button type="button" onClick={goUp} aria-label="Up to the enclosing folder" title="Up to the enclosing folder" className={NAV_BUTTON}>
                      <ArrowUpIcon />
                    </button>
                  ) : null}
                </div>
              ) : null}
              <div className="min-w-0 flex-1">
                {scope === "bucket" && path.length && !searching ? (
                  <nav aria-label="Breadcrumb" className="scroll-quiet mb-0.5 flex items-center gap-1 overflow-x-auto text-xs text-ink-muted">
                    {[bucketTitle, ...path.slice(0, -1)].map((segment, index) => (
                      <span key={index} className="flex shrink-0 items-center gap-1">
                        <button type="button" onClick={() => goTo(path.slice(0, index))} className="max-w-44 truncate rounded-md py-1 hover:text-ink" title={segment}>
                          {segment}
                        </button>
                        <ChevronRight size={12} />
                      </span>
                    ))}
                  </nav>
                ) : null}
                <div className="flex items-center gap-2">
                  <h1 className="truncate font-display text-[23px] font-semibold leading-tight tracking-[-0.035em] text-ink sm:text-[26px]" title={heading}>
                    {heading}
                  </h1>
                  {currentFolder ? (
                    <button
                      type="button"
                      onClick={() => saveItem("star", currentFolder, !starred.has(currentFolder.id))}
                      aria-label={`Star ${currentFolder.name}`}
                      aria-pressed={starred.has(currentFolder.id)}
                      title={starred.has(currentFolder.id) ? "Remove from starred" : "Add to starred"}
                      className={`flex size-9 shrink-0 items-center justify-center rounded-lg transition hover:bg-surface-sunken ${
                        starred.has(currentFolder.id) ? "text-warning" : "text-ink-faint hover:text-ink"
                      }`}
                    >
                      <StarIcon size={18} fill={starred.has(currentFolder.id) ? "currentColor" : "none"} />
                    </button>
                  ) : null}
                  {currentFolder ? (
                    <button
                      type="button"
                      onClick={() => setShareFor(currentFolder)}
                      aria-haspopup="dialog"
                      aria-label={`Share ${currentFolder.name}`}
                      title="Share this folder"
                      className="-ml-2 flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-faint transition hover:bg-surface-sunken hover:text-ink"
                    >
                      <ShareIcon size={18} />
                    </button>
                  ) : null}
                  {scope === "bucket" && readOnly ? (
                    <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-ink-muted">
                      <LockIcon size={13} /> Read-only
                    </span>
                  ) : null}
                  {scope === "bucket" && live ? (
                    <button
                      type="button"
                      onClick={() => setLive(false)}
                      title="Stop watching this folder"
                      className="flex shrink-0 items-center gap-1.5 rounded-full bg-success-soft px-2 py-1 text-xs font-medium text-success-ink"
                    >
                      <span className="live-dot size-1.5 rounded-full bg-success" />
                      Live{freshIds.size ? ` · ${freshIds.size} new` : ""}
                      <CloseIcon size={12} />
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
            {scope !== "shared" ? (
              <ListingControls
                filter={filter}
                onFilter={(next) => {
                  setFilter(next);
                  setSelectedId(null);
                  onCheckAll(false);
                }}
                view={view}
                onView={setView}
                sort={sort}
                onSort={scope === "recent" ? undefined : setSort}
                onRefresh={scope === "bucket" ? refreshListing : undefined}
                loading={listingLoading}
              />
            ) : null}
          </div>
          {scope === "bucket" && searching ? (
            <p className="text-[13px] text-ink-muted" aria-live="polite">
              {!foundHere
                ? "Searching all of"
                : "error" in foundHere
                  ? `Search failed (${foundHere.error}) — showing matches in opened folders of`
                  : foundHere.total > foundHere.nodes.filter((node) => node.kind === "file").length
                    ? `First ${foundHere.nodes.filter((node) => node.kind === "file").length.toLocaleString("en-US")} of ${foundHere.total.toLocaleString("en-US")} matching files in`
                    : `${foundHere.total.toLocaleString("en-US")} matching file${foundHere.total === 1 ? "" : "s"} in`}{" "}
              <button
                type="button"
                onClick={() => setQuery("")}
                className="font-medium text-accent-strong hover:underline hover:underline-offset-2"
              >
                {bucket.name}
              </button>
              {foundHere && "truncated" in foundHere && foundHere.truncated ? " — the first 100,000 objects were searched." : "."}
            </p>
          ) : null}

          {scope === "bucket" && activeDisk && activeDisk.level !== "ok" ? (
            <div
              role={activeDisk.level === "full" ? "alert" : "status"}
              className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[13px] text-ink ${
                activeDisk.level === "full" ? "border-danger/30 bg-danger/10" : "border-warning/40 bg-warning/10"
              }`}
            >
              <InfoIcon size={16} className={`mt-px shrink-0 ${activeDisk.level === "full" ? "text-danger" : "text-warning"}`} />
              <p>
                <span className="font-semibold">
                  {activeConnection?.name} is {Math.floor(activeDisk.ratio * 100)}% full
                </span>{" "}
                — {formatBytes(activeDisk.available)} free of {formatBytes(activeDisk.total)}.{" "}
                {activeDisk.level === "full"
                  ? "Uploads and copies are paused until you delete something."
                  : `Uploads stop at ${Math.round(activeDisk.blockAt * 100)}%; delete what you don't need, or move it to another provider.`}
              </p>
            </div>
          ) : null}

          {checkedNodes.length ? (
            <div role="group" aria-label="Selected items" className="flex flex-wrap items-center gap-1 rounded-xl bg-accent-soft px-2 py-1 text-[13px]">
              <span className="tnum mr-auto px-1 font-semibold text-ink">{checkedNodes.length} selected</span>
              <button type="button" onClick={() => openZip(checkedNodes)} aria-label="Download zip" title="Download zip" className="flex h-9 items-center gap-1.5 rounded-lg px-2 font-medium hover:bg-surface-sunken">
                <DownloadIcon /><span className="hidden sm:inline">Download zip</span>
              </button>
              {!readOnly ? <ItemActions single={checkedNodes.length === 1} onAction={(action) => openAction(action, checkedNodes)} /> : null}
              <button type="button" onClick={() => onCheckAll(false)} aria-label="Clear selection" className={NAV_BUTTON}>
                <CloseIcon />
              </button>
            </div>
          ) : null}

          {currentTable && !searching ? (
            <LakeBanner table={currentTable} prefix={tablePrefix} onDetails={() => setTableFor(currentTable)} />
          ) : null}

          {scope === "bucket" && hasBucket && !searching ? (
            <FolderNoteCard
              connectionId={tableConnection}
              prefix={tablePrefix}
              editing={noteEditingFor === folderId}
              onEditingChange={(editing) => setNoteEditingFor(editing ? folderId : null)}
              onNotify={setToast}
            />
          ) : null}
          {scope === "bucket" && hasBucket && !searching && readmeOf(nodes) ? (
            <FolderReadme
              key={readmeOf(nodes)!.id}
              connectionId={tableConnection}
              node={readmeOf(nodes)!}
              onOpenKey={(key) => openKeyIn(bucket.id, key)}
            />
          ) : null}

          {/* Listing */}
          <section className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {creatingFolder ? (
              <div className="flex items-center gap-3 border-b border-line bg-accent-soft px-5 py-3">
                <FolderIcon size={18} className="shrink-0 text-accent" />
                <input
                  ref={folderInputRef}
                  value={folderName}
                  onChange={(event) => setFolderName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") commitFolder();
                    if (event.key === "Escape") {
                      setCreatingFolder(false);
                      setFolderName("");
                    }
                  }}
                  placeholder="Folder name"
                  aria-label="New folder name"
                  className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-[14px] outline-none focus:border-accent focus:ring-[3px] focus:ring-accent-ring"
                />
                <button
                  type="button"
                  onClick={commitFolder}
                  className="spring inline-flex items-center gap-1.5 rounded-full bg-action px-3 py-1.5 text-[13px] font-semibold text-on-action transition hover:bg-action-hover active:scale-[0.97]"
                >
                  <CheckIcon size={14} />
                  Create
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingFolder(false);
                    setFolderName("");
                  }}
                  className="rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-ink-muted hover:bg-surface-sunken"
                >
                  Cancel
                </button>
              </div>
            ) : null}

            <div ref={listScrollRef} className="scroll-quiet min-h-0 flex-1 overflow-y-auto">
              {scope === "shared" ? (
                <div className="p-3">
                  <SharedLinksView connections={connections} query={query} onReveal={revealLink} onNotify={setToast} />
                </div>
              ) : listingLoading ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 px-8 py-16 text-center" role="status">
                  <RefreshIcon size={22} className="animate-spin text-ink-faint" />
                  <p className="text-[13.5px] text-ink-muted">
                    Listing {`${[bucket.name, ...path].join("/")}/`}…
                  </p>
                </div>
              ) : listing?.status === "error" ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 px-8 py-16 text-center" role="alert">
                  <p className="text-[15px] font-semibold text-ink">Couldn&rsquo;t list this folder</p>
                  <p className="max-w-[42ch] text-[13.5px] text-ink-muted">{listing.message}</p>
                  <button
                    type="button"
                    onClick={refreshListing}
                    className="spring mt-1 rounded-full border border-line-strong px-3.5 py-1.5 text-[13px] font-medium text-accent-strong transition hover:bg-accent-soft active:scale-[0.97]"
                  >
                    Try again
                  </button>
                </div>
              ) : nodes.length === 0 && scope === "bucket" && searching && !foundHere ? (
                // The server is still searching the whole bucket: not "no matches" yet.
                <div className="flex h-full flex-col items-center justify-center gap-3 px-8 py-16 text-center" role="status">
                  <RefreshIcon size={22} className="animate-spin text-ink-faint" />
                  <p className="text-[13.5px] text-ink-muted">Searching all of {bucket.name}…</p>
                </div>
              ) : nodes.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 px-8 py-16 text-center">
                  <span className="flex size-12 items-center justify-center rounded-2xl bg-surface-sunken text-ink-faint">
                    <SearchIcon size={22} />
                  </span>
                  <p className="text-[15px] font-semibold text-ink">
                    {filter !== "all"
                      ? `Nothing here matches “${QUICK_FILTERS.find((item) => item.id === filter)?.label}”`
                      : searching
                      ? `No objects match “${query.trim()}”`
                      : scope !== "bucket"
                        ? `Nothing in ${SCOPE_LABELS[scope]} yet`
                        : path.length
                          ? "This folder is empty"
                          : "This bucket is empty"}
                  </p>
                  <p className="max-w-[34ch] text-[13.5px] text-ink-muted">
                    {filter !== "all" ? "Choose another filter to see more files." : searching
                      ? "Try a different name, extension, or path fragment."
                      : scope === "starred"
                        ? "Star an object from any bucket and it will be collected here."
                        : scope === "team"
                          ? "Pin a file or folder from its inspector and everyone here sees it."
                        : scope === "recent"
                          ? "Files you open or upload will show up here."
                          : readOnly ? "This connection is read-only." : "Use Upload to add files or its menu to create a folder."}
                  </p>
                  {filter !== "all" ? (
                    <button
                      type="button"
                      onClick={() => setFilter("all")}
                      className="spring mt-1 rounded-full border border-line-strong px-3.5 py-1.5 text-[13px] font-medium text-accent-strong transition hover:bg-accent-soft active:scale-[0.97]"
                    >
                      Show all files
                    </button>
                  ) : null}
                </div>
              ) : view === "list" ? (
                <FileTable
                  scrollRef={listScrollRef}
                  nodes={nodes}
                  checked={checked}
                  onCheck={onCheck}
                  onCheckAll={onCheckAll}
                  selectedId={selectedId}
                  onSelect={(node) => setSelectedId(node.id)}
                  onOpen={openNode}
                  onOpenLocation={openLocation}
                  onInspect={inspectFolder}
                  sort={sort}
                  onSortChange={changeSort}
                  starred={starred}
                  onToggleStar={toggleStar}
                  showPath={crossBucket}
                  fresh={freshIds}
                />
              ) : (
                <FileGrid
                  scrollRef={listScrollRef}
                  nodes={nodes}
                  checked={checked}
                  onCheck={onCheck}
                  selectedId={selectedId}
                  onSelect={(node) => setSelectedId(node.id)}
                  onOpen={openNode}
                  onOpenLocation={openLocation}
                  onInspect={inspectFolder}
                  starred={starred}
                  onToggleStar={toggleStar}
                  showPath={crossBucket}
                  fresh={freshIds}
                />
              )}
              {listing?.status === "ok" && listing.nextToken && !searching ? (
                <LoadMore onLoad={loadMore} />
              ) : null}
            </div>

            {scope === "shared" ? null : (
            <footer className="flex items-center justify-between gap-2 border-t border-line px-1 pt-2 lg:gap-4 lg:pt-3">
              <p className="tnum text-[12.5px] text-ink-muted">
                {summary.files} object{summary.files === 1 ? "" : "s"}
                {summary.folders
                  ? ` · ${summary.folders} folder${summary.folders === 1 ? "" : "s"}`
                  : ""}{" "}
                · {formatBytes(summary.bytes)}
                {listing?.status === "ok" && listing.nextToken ? " so far — more below" : ""}
              </p>
              <button
                type="button"
                onClick={() => setCloudOpen(true)}
                className="order-first inline-flex shrink-0 items-center gap-1 py-1 text-[12.5px] font-medium text-accent-strong hover:underline lg:hidden"
              >
                <HomeCloudIcon size={17} /> Personal cloud
              </button>
              {scope === "bucket" && activeConnection ? (
                <span
                  className="hidden min-w-0 items-center gap-1.5 text-xs text-ink-muted sm:flex"
                  title={connectionHealth?.message ?? activeConnection.name}
                >
                  {connectionHealth ? <span className={`size-1.5 shrink-0 rounded-full ${connectionHealth.ok ? "bg-success" : "bg-danger"}`} /> : null}
                  <span className="truncate">
                    {targetOf(activeConnection)}
                    {connectionHealth && (connectionHealth.ok ? ` · ${connectionHealth.ms} ms` : " · Unreachable")}
                  </span>
                </span>
              ) : null}
            </footer>
            )}
          </section>
          </>
        )}
      </main>

      {/* Quick Look inspector — docked on wide screens, width animates open and shut */}
      <div
        className={`spring hidden shrink-0 overflow-hidden transition-[width] duration-300 xl:block ${
          selectedNode && providers.length ? "w-[374px]" : "w-0"
        }`}
        aria-hidden={selectedNode ? undefined : true}
        inert={!selectedNode}
      >
        <div className="h-full w-[374px] py-4 pr-6">
          {shownNode ? (
            <DetailPanel
              node={shownNode}
              onClose={() => setSelectedId(null)}
              starred={starred.has(shownNode.id)}
              onToggleStar={() => toggleStar(shownNode.id)}
              teamPinned={saved.team.has(shownNode.id)}
              onToggleTeamPin={() => toggleTeamPin(shownNode.id)}
              onShare={() => openShare(shownNode.id)}
              onZip={() => openZip([shownNode])}
              onQuickLook={() => setQuickLookId(shownNode.id)}
              onPreviewData={() =>
                setDataPreview({ connectionId: resolveBucket(bucketIdOf(shownNode.id)).remote.connectionId, key: keyOf(shownNode) })
              }
              bucket={resolveBucket(bucketIdOf(shownNode.id))}
              connection={connections.find((c) => shownNode.id.startsWith(`${c.id}/`))}
              folderContents={contentsOf(shownNode)}
              onOpenNode={openNode}
              onSelectNode={(child) => setSelectedId(child.id)}
              onAction={(action, node) => openAction(action, [node])}
              onNotify={setToast}
            />
          ) : null}
        </div>
      </div>

      {/* Detail panel — overlay below xl */}
      {selectedNode ? (
        <div className="fixed inset-0 z-40 xl:hidden">
          <button
            type="button"
            aria-label="Close details"
            onClick={() => setSelectedId(null)}
            className="absolute inset-0 bg-black/25 backdrop-blur-[3px]"
          />
          <div className="absolute inset-y-0 right-0 w-full max-w-[380px] p-3">
            <DetailPanel
              node={selectedNode}
              onClose={() => setSelectedId(null)}
              starred={starred.has(selectedNode.id)}
              onToggleStar={() => toggleStar(selectedNode.id)}
              teamPinned={saved.team.has(selectedNode.id)}
              onToggleTeamPin={() => toggleTeamPin(selectedNode.id)}
              onShare={() => openShare(selectedNode.id)}
              onZip={() => openZip([selectedNode])}
              onQuickLook={() => setQuickLookId(selectedNode.id)}
              onPreviewData={() =>
                setDataPreview({ connectionId: resolveBucket(bucketIdOf(selectedNode.id)).remote.connectionId, key: keyOf(selectedNode) })
              }
              bucket={resolveBucket(bucketIdOf(selectedNode.id))}
              connection={connections.find((c) => selectedNode.id.startsWith(`${c.id}/`))}
              folderContents={contentsOf(selectedNode)}
              onOpenNode={openNode}
              onSelectNode={(child) => setSelectedId(child.id)}
              onAction={(action, node) => openAction(action, [node])}
              onNotify={setToast}
            />
          </div>
        </div>
      ) : null}

      {shareFor && addressOf(shareFor) ? (
        <ShareDialog
          key={shareFor.id}
          node={shareFor}
          connection={addressOf(shareFor)!.owner}
          connections={connections}
          onClose={() => setShareFor(null)}
          onNotify={setToast}
          onJob={followJob}
        />
      ) : null}

      {compareOpen && activeConnection ? (
        <CompareDialog
          connections={connections}
          left={{ connectionId: activeConnection.id, prefix: tablePrefix }}
          onClose={() => setCompareOpen(false)}
          onJob={followTransfer}
        />
      ) : null}
      {sqlStart !== null && activeConnection ? (
        <SqlConsole
          connection={activeConnection}
          connections={connections}
          initialSql={sqlStart}
          onClose={() => setSqlStart(null)}
          onSaved={(connectionId) => {
            const target = connections.find((connection) => connection.id === connectionId);
            if (target) invalidateBucket(bucketIdFor(target));
          }}
        />
      ) : null}
      {quickLookId && lookup.get(quickLookId) ? (
        <QuickLook
          node={lookup.get(quickLookId)!}
          connectionId={resolveBucket(bucketIdOf(quickLookId)).remote.connectionId}
          files={nodes.filter((node) => node.kind === "file")}
          onNavigate={(node) => {
            setSelectedId(node.id);
            setQuickLookId(node.id);
          }}
          onClose={() => setQuickLookId(null)}
          onOpenKey={(key) => {
            setQuickLookId(null);
            openKeyIn(bucketIdOf(quickLookId), key);
          }}
        />
      ) : null}
      <DataPreviewDialog
        connectionId={dataPreview?.connectionId ?? ""}
        objectKey={dataPreview?.key ?? null}
        onClose={() => setDataPreview(null)}
      />
      <LakeTableDialog connectionId={tableConnection} table={tableFor} onClose={() => setTableFor(null)} />
      <TableChangeDialog
        changes={tablePrompt?.changes ?? null}
        verb={tablePrompt?.verb ?? ""}
        onConfirm={() => {
          const proceed = tablePrompt?.proceed;
          setTablePrompt(null);
          proceed?.();
        }}
        onCancel={() => setTablePrompt(null)}
      />

      {zipFor ? (
        <ZipDialog connection={zipFor.connection} request={zipFor.request} onClose={() => setZipFor(null)} onNotify={setToast} />
      ) : null}

      {dialog?.kind === "rename" ? (
        <RenameDialog
          key={dialog.node.id}
          open
          currentName={dialog.node.name}
          isFolder={dialog.node.kind === "folder"}
          onClose={() => setDialog(null)}
          onRename={(name) =>
            runOperation({ op: "rename", items: [itemsOf([dialog.node])[0]], name }, "Renamed")
          }
        />
      ) : null}
      {dialog?.kind === "move" || dialog?.kind === "copy" ? (
        <DestinationDialog
          key={`${dialog.kind}-${dialog.nodes.map((node) => node.id).join(",")}`}
          open
          mode={dialog.kind}
          count={dialog.nodes.length}
          connectionId={bucket.remote.connectionId}
          bucketName={bucket.name}
          startPath={path}
          onClose={() => setDialog(null)}
          targets={
            dialog.kind === "copy"
              ? connections.filter((connection) => !connection.readOnly).map(({ id, name, bucket: target }) => ({ id, name, bucket: target }))
              : undefined
          }
          onConfirm={(destination, targetConnectionId) =>
            targetConnectionId !== bucket.remote.connectionId
              ? runTransfer(itemsOf(dialog.nodes), targetConnectionId, destination)
              : runOperation({ op: dialog.kind, items: itemsOf(dialog.nodes), destination }, dialog.kind === "move" ? "Moved" : "Copied")
          }
        />
      ) : null}
      {dialog?.kind === "metadata" ? (
        <MetadataDialog
          key={`metadata-${dialog.nodes.map((node) => node.id).join(",")}`}
          connectionId={bucket.remote.connectionId}
          nodes={dialog.nodes}
          onClose={() => setDialog(null)}
          onSubmit={(change) => runOperation({ op: "metadata", items: itemsOf(dialog.nodes), change }, "Updated")}
        />
      ) : null}
      {dialog?.kind === "delete" ? (
        <DeleteDialog
          key={`delete-${dialog.nodes.map((node) => node.id).join(",")}`}
          open
          names={dialog.nodes.map((node) => (node.kind === "folder" ? `${node.name}/` : node.name))}
          folderCount={dialog.nodes.filter((node) => node.kind === "folder").length}
          onClose={() => setDialog(null)}
          onDelete={() => runOperation({ op: "delete", items: itemsOf(dialog.nodes) }, "Deleted")}
        />
      ) : null}

      <AddProviderDialog
        open={addProviderOpen}
        onClose={() => setAddProviderOpen(false)}
        onConnect={connectProvider}
        existingNames={providers.map((provider) => provider.name)}
      />

      {settingsFor && connections.some((connection) => connection.id === settingsFor) ? (
        <ConnectionSettingsDialog
          connection={connections.find((connection) => connection.id === settingsFor)!}
          connections={connections}
          onClose={() => setSettingsFor(null)}
          onChange={(updated) =>
            setConnections((current) =>
              current.map((item) =>
                item.id === updated.id
                  ? updated
                  : // There's one share bucket: the server unmarked the old one as well.
                    updated.settings.shareTarget && item.settings.shareTarget
                    ? { ...item, settings: { ...item.settings, shareTarget: undefined } }
                    : item,
              ),
            )
          }
        />
      ) : null}

      {xrayOpen && activeConnection ? (
        <XrayDialog
          open
          onClose={() => setXrayOpen(false)}
          connection={activeConnection}
          onOpenFile={(key) => {
            const parts = key.split("/");
            navigate({ scope: "bucket", bucketId: bucket.id, path: parts.slice(0, -1) });
            setSelectedId(`${bucket.id}:${key}`);
          }}
        />
      ) : null}

      {analyticsOpen && activeConnection ? (
        <AnalyticsDialog
          open
          onClose={() => setAnalyticsOpen(false)}
          connection={activeConnection}
          bucketName={bucket.title}
          path={path}
          disk={activeDisk}
          onConnectionChange={(updated) =>
            setConnections((current) => current.map((item) => (item.id === updated.id ? updated : item)))
          }
          onOpenFile={(key) => {
            const parts = key.split("/");
            navigate({ scope: "bucket", bucketId: bucket.id, path: parts.slice(0, -1) });
            setSelectedId(`${bucket.id}:${key}`);
          }}
        />
      ) : null}

      {historyOpen && activeConnection ? (
        <HistoryDialog
          open
          onClose={() => setHistoryOpen(false)}
          connection={activeConnection}
          bucketName={bucket.title}
          path={path}
          onOpen={(key) => {
            const parts = key.replace(/\/$/, "").split("/").filter(Boolean);
            if (!key || key.endsWith("/")) {
              navigate({ scope: "bucket", bucketId: bucket.id, path: parts });
            } else {
              navigate({ scope: "bucket", bucketId: bucket.id, path: parts.slice(0, -1) });
              setSelectedId(`${bucket.id}:${key}`);
            }
          }}
        />
      ) : null}

      {jobs.length ? (
        <JobsTray
          jobs={jobs}
          raised={uploads.length > 0}
          onCancel={(id) => {
            api.cancelJob(id).catch((error: Error) => setToast(error.message));
          }}
          onDismiss={dismissFinished}
        />
      ) : null}

      {uploads.length ? (
        <UploadTray
          uploads={uploads}
          onCancel={(id) => uploadCancels.current.get(id)?.()}
          onDismiss={() => setUploads((current) => current.filter((item) => item.status === "uploading" || item.status === "queued"))}
        />
      ) : null}

      {/* Always mounted: a live region inserted together with its text is often not announced. */}
      <div role="status" aria-live="polite" className="pointer-events-none fixed bottom-10 left-1/2 z-50 -translate-x-1/2">
        {(toast ?? connectionsError) ? (
          <div key={toast ?? connectionsError} className="material-thick toast-in rounded-full border border-line px-4 py-2 text-[13px] font-medium text-ink shadow-pop">
            {toast ?? connectionsError}
          </div>
        ) : null}
      </div>
      </div>
    </div>
  );
}
