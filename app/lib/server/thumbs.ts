import "server-only";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, unlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataDir } from "./db";
import type { StorageDriver } from "./drivers";

/**
 * Thumbnails: a 512 px WebP per image, made once from the original and kept on disk under
 * JVINU_DATA_DIR/thumbs, keyed by connection + key + version (the object's ETag, as the
 * provider says — never the version a request names), so a changed file gets a new one. The cache has a size cap (JVINU_THUMB_CACHE_MB, default
 * 1 GB) and evicts what was used least recently. A file that can't be thumbnailed is
 * remembered too, so its original isn't downloaded again just to fail again. For an
 * encrypted connection the cached file is sealed with the connection's own key, so a copy
 * of the data directory shows nothing of what's in the bucket.
 */

/** Originals above this aren't fetched for a thumbnail. */
export const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
const MAX_EDGE = 512;
/** Formats worth trying; anything sharp can't read falls back to the file's glyph. */
export const THUMBNAILABLE = /\.(jpe?g|png|gif|webp|avif|tiff?|heic|heif)$/i;

const capBytes = () => Math.max(1, Number(process.env.JVINU_THUMB_CACHE_MB || 1024)) * 1024 * 1024;
const directory = () => path.join(dataDir(), "thumbs");

type Entry = { size: number; used: number };
/**
 * What one cached file counts for against the cap: its size, but at least a disk block, so
 * the empty markers for files that can't be thumbnailed are evicted like the rest.
 */
const weigh = (size: number) => Math.max(size, 4096);
let index: Promise<Map<string, Entry>> | null = null;
let total = 0;

/** What's on disk, read once per process (so the cache survives restarts). */
function loadIndex(): Promise<Map<string, Entry>> {
  index ??= (async () => {
    const dir = directory();
    await mkdir(dir, { recursive: true });
    const entries = new Map<string, Entry>();
    for (const name of await readdir(dir)) {
      if (!name.endsWith(".webp") && !name.endsWith(".none")) continue;
      try {
        const info = await stat(path.join(dir, name));
        entries.set(name, { size: info.size, used: info.mtimeMs });
        total += weigh(info.size);
      } catch {
        // Gone between readdir and stat.
      }
    }
    return entries;
  })();
  return index;
}

const nameOf = (connectionId: string, key: string, version: string) =>
  createHash("sha256").update(`${connectionId}\n${key}\n${version}`).digest("hex");

async function touch(entries: Map<string, Entry>, file: string) {
  const entry = entries.get(file);
  if (!entry) return;
  entry.used = Date.now();
  const now = new Date();
  await utimes(path.join(directory(), file), now, now).catch(() => {});
}

async function put(file: string, data: Buffer) {
  const entries = await loadIndex();
  const target = path.join(directory(), file);
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, data);
  await rename(temporary, target);
  const previous = entries.get(file);
  if (previous) total -= weigh(previous.size);
  entries.set(file, { size: data.length, used: Date.now() });
  total += weigh(data.length);
  await evict(entries);
}

/** Least recently used first, down to 90% of the cap so eviction isn't constant. */
async function evict(entries: Map<string, Entry>) {
  const cap = capBytes();
  if (total <= cap) return;
  const oldest = [...entries].sort((a, b) => a[1].used - b[1].used);
  for (const [file, entry] of oldest) {
    if (total <= cap * 0.9) break;
    await unlink(path.join(directory(), file)).catch(() => {});
    entries.delete(file);
    total -= weigh(entry.size);
  }
}

/** At most `size` of `work` at a time; the rest wait their turn, in order. */
function limiter(size: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async function <T>(work: () => Promise<T>): Promise<T> {
    if (running >= size) await new Promise<void>((resolve) => waiting.push(resolve));
    running += 1;
    try {
      return await work();
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}

/**
 * Originals held in memory at once: each may be up to MAX_SOURCE_BYTES, so a folder of big
 * photos, or many requests, can't fill the server's memory with downloads.
 */
export const MAX_PARALLEL_READS = 4;
const reading = limiter(MAX_PARALLEL_READS);
/** Renders at most a couple at a time: thumbnails are CPU work, and decoding takes memory. */
const rendering = limiter(2);

async function render(source: Buffer): Promise<Buffer | null> {
  const sharp = (await import("sharp")).default;
  try {
    return await sharp(source, { failOn: "error", limitInputPixels: 120_000_000, animated: false })
      .rotate() // honour EXIF orientation
      .resize(MAX_EDGE, MAX_EDGE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 76, effort: 3 })
      .toBuffer();
  } catch {
    return null;
  }
}

/** Reads an object fully, giving up (and cancelling the read) past `limit`. */
async function readAll(driver: StorageDriver, key: string, limit: number): Promise<Buffer | null> {
  const object = await driver.read(key);
  if (object.size !== undefined && object.size > limit) {
    await object.stream.cancel().catch(() => {});
    return null;
  }
  const reader = object.stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, length);
}

const inFlight = new Map<string, Promise<Buffer | null>>();

/**
 * The thumbnail for one version of an object: from disk if made before, otherwise made
 * now (once, however many requests ask at the same time). null when the file can't be
 * thumbnailed — too large, or not an image sharp can read.
 */
export async function thumbnailFor(driver: StorageDriver, connectionId: string, key: string, version: string): Promise<Buffer | null> {
  const entries = await loadIndex();
  // Only versions the provider named were ever cached, so a hit needs no lookup.
  const cached = await fromCache(driver, entries, nameOf(connectionId, key, version));
  if (cached !== undefined) return cached;
  // Otherwise the provider says which version this is: a request can't make up new ones,
  // each a fresh download of the original.
  const found = await driver.findFile(key);
  if (!found) return null;
  const name = nameOf(connectionId, key, found.etag ?? `${found.size}:${found.lastModified ?? ""}`);
  const again = await fromCache(driver, entries, name);
  if (again !== undefined) return again;

  const cipher = driver.cacheCipher;
  let pending = inFlight.get(name);
  if (!pending) {
    pending = (async () => {
      // The download and the render both happen inside a reading turn: the original is
      // let go before another one is fetched.
      const thumb = await reading(async () => {
        const source = await readAll(driver, key, MAX_SOURCE_BYTES);
        return source ? rendering(() => render(source)) : null;
      });
      // Remember failures as an empty marker: the original isn't fetched again for nothing.
      const stored = thumb && cipher ? Buffer.from(cipher.seal(thumb)) : thumb;
      await put(stored ? `${name}.webp` : `${name}.none`, stored ?? Buffer.alloc(0));
      return thumb;
    })().finally(() => inFlight.delete(name));
    inFlight.set(name, pending);
  }
  return pending;
}

/** A cached thumbnail, null for a remembered failure, undefined when there's nothing cached. */
async function fromCache(driver: StorageDriver, entries: Map<string, Entry>, name: string): Promise<Buffer | null | undefined> {
  const cipher = driver.cacheCipher;
  if (entries.has(`${name}.webp`)) {
    try {
      const data = await readFile(path.join(directory(), `${name}.webp`));
      void touch(entries, `${name}.webp`);
      return cipher ? Buffer.from(cipher.open(data)) : data;
    } catch {
      entries.delete(`${name}.webp`); // gone, or unreadable: make it again
    }
  }
  if (entries.has(`${name}.none`)) {
    void touch(entries, `${name}.none`);
    return null;
  }
  return undefined;
}

/** For tests and diagnostics: what the cache holds now. */
export async function thumbCacheStats() {
  const entries = await loadIndex();
  return { files: entries.size, bytes: total, cap: capBytes() };
}
