import { fileExtension, type PreviewKind, type StorageNode } from "../lib/storage";
import { FolderSymbol } from "./symbols";
import {
  ArchiveIcon,
  AudioIcon,
  CodeIcon,
  DataIcon,
  DocumentIcon,
  FolderIcon,
  ImageIcon,
  VectorIcon,
  VideoIcon,
} from "./icons";

type Tint = { bg: string; fg: string };

/** File category colours with a translucent background for both themes. */
export const TINTS: Record<PreviewKind, Tint> = {
  folder: { bg: "rgb(10 132 255 / 0.15)", fg: "#1f8bff" },
  image: { bg: "rgb(230 110 67 / 0.16)", fg: "#e56d43" },
  vector: { bg: "rgb(0 167 152 / 0.16)", fg: "#07998c" },
  video: { bg: "rgb(255 45 85 / 0.14)", fg: "#f2335a" },
  audio: { bg: "rgb(35 137 190 / 0.16)", fg: "#258ac5" },
  document: { bg: "rgb(255 59 48 / 0.13)", fg: "#f0443a" },
  archive: { bg: "rgb(162 132 94 / 0.18)", fg: "#a2845e" },
  code: { bg: "rgb(48 176 199 / 0.16)", fg: "#2aa5bb" },
  data: { bg: "rgb(52 199 89 / 0.15)", fg: "#2fb352" },
};

const GLYPHS: Record<PreviewKind, (p: { size?: number }) => React.ReactElement> = {
  folder: FolderIcon,
  image: ImageIcon,
  vector: VectorIcon,
  video: VideoIcon,
  audio: AudioIcon,
  document: DocumentIcon,
  archive: ArchiveIcon,
  code: CodeIcon,
  data: DataIcon,
};

export function FileGlyph({
  preview,
  size = 38,
  radius = 12,
  onTint = false,
}: {
  preview: PreviewKind;
  size?: number;
  radius?: number;
  /** Sitting on a tile already painted in this tint: lift the chip off it. */
  onTint?: boolean;
}) {
  const tint = TINTS[preview];
  const Glyph = GLYPHS[preview];
  return (
    <span
      className="flex shrink-0 items-center justify-center"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: onTint ? "var(--surface-raised)" : tint.bg,
        color: tint.fg,
        boxShadow: onTint ? "0 1px 2px rgb(0 0 0 / 0.12)" : undefined,
      }}
    >
      <Glyph size={Math.round(size * 0.5)} />
    </span>
  );
}

/** In a listing, a short format label stays readable even when the name is truncated. */
const FORMATS = new Map<string, [string, string]>([
  ["pdf", ["PDF", "#d53949"]],
  ["doc", ["DOC", "#2463cb"]],
  ["docx", ["DOC", "#2463cb"]],
  ["ppt", ["PPT", "#c34922"]],
  ["pptx", ["PPT", "#c34922"]],
  ["csv", ["CSV", "#078360"]],
  ["xls", ["XLS", "#078360"]],
  ["xlsx", ["XLS", "#078360"]],
  ["json", ["JSON", "#0a777e"]],
  ["jsonl", ["JSONL", "#0a777e"]],
  ["sql", ["SQL", "#1964be"]],
  ["parquet", ["PARQ", "#146c98"]],
  ["avro", ["AVRO", "#146c98"]],
  ["txt", ["TXT", "#566881"]],
  ["md", ["MD", "#566881"]],
  ["zip", ["ZIP", "#95602a"]],
]);

export function ListingGlyph({ node, size = 34 }: { node: StorageNode; size?: number }) {
  if (node.kind === "folder") return <FolderSymbol size={size} />;
  const format = FORMATS.get(fileExtension(node.name));
  if (!format) return <FileGlyph preview={node.preview} size={size} radius={size / 4} />;
  const [label, color] = format;
  return (
    <svg aria-hidden="true" width={size} height={size} className="shrink-0" viewBox="0 0 36 36">
      <path d="M7 5a3 3 0 0 1 3-3h12l8 8v21a3 3 0 0 1-3 3H10a3 3 0 0 1-3-3Z" fill="currentColor" className="text-surface-raised dark:text-[#e8eefb]" />
      <path d="M7 5a3 3 0 0 1 3-3h12l8 8v21a3 3 0 0 1-3 3H10a3 3 0 0 1-3-3Z" fill={color} fillOpacity=".08" stroke={color} strokeOpacity=".35" />
      <path d="M22 2v6a2 2 0 0 0 2 2h6Z" fill={color} fillOpacity=".55" />
      <path d="M12 10h6m-6 4h12" stroke={color} strokeWidth="1.5" strokeLinecap="round" opacity=".45" />
      <rect x="3" y="18" width="27" height="12" rx="3" fill={color} />
      <text x="16.5" y="26.8" textAnchor="middle" fill="white" fontWeight="700" fontSize={label.length > 4 ? 7 : 8}>{label}</text>
    </svg>
  );
}
