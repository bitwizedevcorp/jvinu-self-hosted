import "server-only";

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  heic: "image/heic", svg: "image/svg+xml", ico: "image/x-icon", bmp: "image/bmp",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", ogv: "video/ogg",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg",
  opus: "audio/ogg", flac: "audio/flac",
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json",
};

/** A content type from the file name, for stores that keep none (or a useless one). */
export const mimeOf = (key: string): string | undefined => MIME[key.split(".").pop()?.toLowerCase() ?? ""];

/** One media type, with parameters if any: "type/subtype; a=b". A list ("a/b, c/d") isn't one. */
const SINGLE_TYPE = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+(\s*;[^,]*)?$/;

/**
 * The stored type unless it's missing, the generic octet-stream, or not a single media type
 * (a browser could act on any type in a list); then the name decides.
 */
export function effectiveType(key: string, stored?: string): string {
  const usable = stored && SINGLE_TYPE.test(stored.trim()) ? stored : undefined;
  if (usable && !/^(application\/octet-stream|binary\/octet-stream)\b/i.test(usable)) return usable;
  return mimeOf(key) ?? usable ?? "application/octet-stream";
}

/** Is this exactly a PDF's type: "application/pdf", parameters allowed, nothing else? */
export const isPdf = (type: string) => SINGLE_TYPE.test(type.trim()) && type.split(";")[0].trim().toLowerCase() === "application/pdf";
