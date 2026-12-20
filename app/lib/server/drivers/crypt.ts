import "server-only";
import {
  BLOCK_DATA,
  BLOCK_SIZE,
  decryptBlocks,
  decryptBuffer,
  decryptedSize,
  encryptBuffer,
  encryptedSize,
  encryptStream,
  HEADER_SIZE,
  parseHeader,
  splitHeader,
  MAX_ENCRYPTED_SEGMENT,
  nameCipher,
  SUFFIX,
  type NameCipher,
} from "../crypt";
import { mimeOf } from "../mime";
import { StorageUserError, unsatisfiable, type Listing, type ObjectHead, type StorageDriver } from "./types";

/**
 * jvinu encryption: wraps any driver so the provider only ever stores ciphertext, in
 * rclone's crypt format. Names are either left readable (each object gets rclone's ".bin"
 * suffix) or encrypted too, segment by segment (rclone's standard name encryption).
 * Everything else — listing, previews, ranges, search, analytics, operations — works
 * through it unchanged, because names, sizes and byte ranges are translated here.
 */

const isFolderKey = (key: string) => key.endsWith("/");
const plainSize = (size: number) => decryptedSize(size) ?? 0;

/** How names are stored: the one place that turns app keys into stored keys and back. */
type StoredNames = {
  /** App key → stored key, for a file or a folder marker ("a/b/"). */
  stored(key: string): string;
  /** The same, for a key about to be written: refuses names too long to store. */
  storedForWrite(key: string): string;
  /** Stored key → app key, or null for an object this key didn't write (rclone skips those too). */
  shown(key: string): string | null;
  /**
   * A listing prefix: what to ask the service for, and which app keys belong. A prefix that
   * ends inside a name ("Photos/IMG_") can't be encrypted, so its folder is listed and the
   * names filtered here.
   */
  prefix(prefix: string): { stored: string; keep: (key: string) => boolean };
};

/** Names left readable: files get ".bin"; folders and prefixes stay as they are. */
const readableNames: StoredNames = {
  stored: (key) => (isFolderKey(key) ? key : `${key}${SUFFIX}`),
  storedForWrite: (key) => readableNames.stored(key),
  shown: (key) => (isFolderKey(key) ? key : key.endsWith(SUFFIX) ? key.slice(0, -SUFFIX.length) : null),
  prefix: (prefix) => ({ stored: prefix, keep: () => true }),
};

/** Most services refuse keys over 1,024 bytes (S3) or names over 255 characters. */
const MAX_STORED_KEY = 1024;

function encryptedNames(names: NameCipher): StoredNames {
  const map = (key: string, each: (segment: string) => string | null): string | null => {
    const folder = isFolderKey(key);
    const segments = (folder ? key.slice(0, -1) : key).split("/");
    const out: string[] = [];
    for (const segment of segments) {
      const mapped = each(segment);
      if (mapped === null) return null;
      out.push(mapped);
    }
    return `${out.join("/")}${folder ? "/" : ""}`;
  };
  const stored = (key: string) => (key ? map(key, (segment) => names.encrypt(segment))! : "");
  return {
    stored,
    storedForWrite(key) {
      const result = stored(key);
      const longest = Math.max(...result.split("/").map((segment) => segment.length));
      if (longest > MAX_ENCRYPTED_SEGMENT || Buffer.byteLength(result) > MAX_STORED_KEY) {
        throw new StorageUserError(
          "That name is too long to store encrypted: encrypted names are longer than the originals. Keep each file and folder name under about 140 characters, and the whole path shorter.",
          400,
        );
      }
      return result;
    },
    shown: (key) => (key ? map(key, (segment) => names.decrypt(segment)) : ""),
    prefix(prefix) {
      const folder = prefix.slice(0, prefix.lastIndexOf("/") + 1);
      return { stored: stored(folder), keep: folder === prefix ? () => true : (key) => key.startsWith(prefix) };
    },
  };
}

async function readExactly(stream: ReadableStream<Uint8Array>, length: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  while (got < length) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(chunks, got).subarray(0, length);
}

/**
 * `key` is the content key; `names`, when given, encrypts names as well (rclone's
 * filename_encryption = standard). Without it names stay readable, as before.
 */
export function cryptDriver(inner: StorageDriver, key: Uint8Array, names?: NameCipher): StorageDriver {
  const naming = names ? encryptedNames(names) : readableNames;
  const { stored, storedForWrite, shown } = naming;
  const mapFiles = (files: Listing["files"], keep: (key: string) => boolean = () => true) =>
    files.flatMap((file) => {
      const name = shown(file.key);
      return name !== null && keep(name) ? [{ ...file, key: name, size: plainSize(file.size) }] : [];
    });

  return {
    nativeFolders: inner.nativeFolders,

    // Thumbnails of these files are kept sealed with the same key on this server's disk.
    cacheCipher: { seal: (data) => encryptBuffer(key, data), open: (data) => decryptBuffer(key, data) },

    verify: () => inner.verify(),

    list: async (prefix, token) => {
      const { stored: asked, keep } = naming.prefix(prefix);
      const page = await inner.list(asked, token);
      const folders = page.folders.flatMap((folder) => {
        const name = shown(folder);
        return name !== null && keep(name) ? [name] : [];
      });
      return { folders, files: mapFiles(page.files, keep), nextToken: page.nextToken };
    },

    // A file is stored under its key plus the suffix.
    findFile: async (key) => {
      if (!key || isFolderKey(key)) return null;
      const found = await inner.findFile(stored(key));
      return found ? mapFiles([found])[0] ?? null : null;
    },

    listKeys: async (prefix, max) => {
      const { stored: asked, keep } = naming.prefix(prefix);
      const { keys, truncated } = await inner.listKeys(asked, max);
      return {
        keys: keys.flatMap((stored) => {
          const name = shown(stored);
          return name !== null && keep(name) ? [name] : [];
        }),
        truncated,
      };
    },

    inventory: async (prefix, maxPages) => {
      const { stored: asked, keep } = naming.prefix(prefix);
      const { files, truncated } = await inner.inventory(asked, maxPages);
      return { files: mapFiles(files, keep), truncated };
    },

    // Totals in plaintext bytes, from the same flat listing.
    stats: async (prefix, maxPages = 20) => {
      const { stored: asked, keep } = naming.prefix(prefix);
      const { files, truncated } = await inner.inventory(asked, maxPages);
      const mine = mapFiles(files, keep);
      return {
        objects: mine.length,
        bytes: mine.reduce((sum, file) => sum + file.size, 0),
        lastModified: mine.reduce<string | null>((latest, file) => (file.lastModified && (!latest || file.lastModified > latest) ? file.lastModified : latest), null),
        truncated,
      };
    },

    // Nobody but this app can read the bytes: links are always served through it.
    signedUrl: () => Promise.resolve(null),

    head: async (appKey) => {
      let head: Omit<ObjectHead, "encryption"> & { encryption?: ObjectHead["encryption"] };
      if (inner.head) head = await inner.head(stored(appKey));
      else {
        // No metadata call (Dropbox): the header's 32 bytes come with the file's size.
        const object = await inner.read(stored(appKey), { start: 0, end: HEADER_SIZE - 1 });
        await object.stream.cancel().catch(() => {});
        head = { size: object.total };
      }
      const atRest = head.encryption?.state === "encrypted" ? ` · ${head.encryption.detail ?? "also encrypted by the provider"}` : "";
      return {
        ...head,
        size: head.size !== undefined ? plainSize(head.size) : undefined,
        contentType: mimeOf(appKey),
        encryption: { state: "encrypted", keys: "jvinu", detail: `jvinu (rclone crypt, XSalsa20-Poly1305)${atRest}` },
      };
    },

    read: async (appKey, range) => {
      const objectKey = stored(appKey);
      if (!range) {
        const object = await inner.read(objectKey);
        const { nonce, rest } = await splitHeader(object.stream);
        const total = object.size !== undefined ? plainSize(object.size) : undefined;
        return { stream: decryptBlocks(key, nonce, rest, 0), size: total, total };
      }

      // A range means the header first, for the nonce and the file's real size. A range in
      // the first block gets both in one request, which is how players start; a seek
      // further in reads the header, then only the blocks it needs.
      const firstBlock = Math.floor(range.start / BLOCK_DATA);
      let nonce: Uint8Array;
      let cipherTotal: number | undefined;
      let blocks: ReadableStream<Uint8Array> | null = null;
      if (firstBlock === 0) {
        const lastCipherByte = range.end === undefined ? undefined : HEADER_SIZE + (Math.floor(range.end / BLOCK_DATA) + 1) * BLOCK_SIZE - 1;
        const object = await inner.read(objectKey, { start: 0, end: lastCipherByte });
        ({ nonce, rest: blocks } = await splitHeader(object.stream));
        cipherTotal = object.total ?? (object.range ? undefined : object.size);
      } else {
        const header = await inner.read(objectKey, { start: 0, end: HEADER_SIZE - 1 });
        nonce = parseHeader(await readExactly(header.stream, HEADER_SIZE));
        cipherTotal = header.total;
      }
      if (cipherTotal === undefined) {
        await blocks?.cancel().catch(() => {});
        throw new StorageUserError("The service didn't report this file's size, so it can't be read in parts.", 502);
      }
      const total = plainSize(cipherTotal);
      if (range.start >= total) {
        await blocks?.cancel().catch(() => {});
        throw unsatisfiable();
      }
      const end = Math.min(range.end ?? total - 1, total - 1);
      if (!blocks) {
        const lastBlock = Math.floor(end / BLOCK_DATA);
        const cipherStart = HEADER_SIZE + firstBlock * BLOCK_SIZE;
        const cipherEnd = Math.min(cipherTotal - 1, HEADER_SIZE + (lastBlock + 1) * BLOCK_SIZE - 1);
        blocks = (await inner.read(objectKey, { start: cipherStart, end: cipherEnd })).stream;
      }
      const take = end - range.start + 1;
      return {
        stream: decryptBlocks(key, nonce, blocks, firstBlock, range.start - firstBlock * BLOCK_DATA, take),
        size: take,
        total,
        range: { start: range.start, end },
      };
    },

    write: async (appKey, body, contentType) =>
      isFolderKey(appKey)
        ? inner.write(storedForWrite(appKey), body, contentType)
        : inner.write(storedForWrite(appKey), encryptBuffer(key, body), "application/octet-stream"),

    upload: async (appKey, body, size) =>
      inner.upload(storedForWrite(appKey), encryptStream(key, body), size === undefined ? undefined : encryptedSize(size), "application/octet-stream"),

    remove: async (keys) => {
      const { failed } = await inner.remove(keys.map(stored));
      return { failed: failed.flatMap((key) => shown(key) ?? []) };
    },

    // Ciphertext copies as it is: the nonce travels in the file's own header.
    copy: async (source, destination, options) => inner.copy(stored(source), storedForWrite(destination), options),

    // Headers describe ciphertext here, so only the class and tags are worth changing.
    metadataSupport: inner.metadataSupport
      ? { ...inner.metadataSupport, contentType: false, cacheControl: false, contentDisposition: false }
      : undefined,
    setMetadata: inner.setMetadata
      ? (appKey, change) => inner.setMetadata!(stored(appKey), { storageClass: change.storageClass, tags: change.tags })
      : undefined,

    rename: inner.rename ? async (source, destination) => inner.rename!(stored(source), storedForWrite(destination)) : undefined,
  };
}

/** New stores need a passphrase at least this long; existing rclone stores keep theirs. */
export const MIN_PASSPHRASE = 12;

/** How a store keeps its names: readable with ".bin", or encrypted (rclone's "standard"). */
export type NameMode = "off" | "standard";

/**
 * Before an encrypted connection is saved, what's already in the bucket must suit it.
 * Files that aren't encrypted would drop out of sight (the connection shows only what it
 * can decrypt), so they're refused; files that are must open with this key, or the
 * passphrase — or rclone's salt — is wrong. A store that already holds files keeps the
 * naming they use, whatever was asked for; an empty one gets `wanted`. Checks the first
 * page of files. `material` is the whole key material (deriveKey).
 */
export async function checkEncryptedBucket(
  inner: StorageDriver,
  material: Uint8Array,
  place: string,
  wanted: NameMode = "off",
): Promise<{ encryptedFiles: number; names: NameMode }> {
  const { files } = await inner.inventory("", 1);
  const names = encryptedNames(nameCipher(material));
  const notOurs = (name: string) =>
    new StorageUserError(
      `This ${place} already holds files that aren't encrypted, such as “${name}”. An encrypted connection shows only the files it can decrypt, so they'd drop out of sight. Choose an empty ${place} (or one that only rclone crypt writes to), or choose Plain to browse these files as they are.`,
      409,
    );
  const wrongPassphrase = (name: string) =>
    new StorageUserError(
      `That passphrase doesn't open the files already in this ${place}, such as “${name}”. Check it — and the salt (rclone's password2), if rclone was set up with one.`,
      422,
    );

  const stored = files.filter((file) => !isFolderKey(file.key));
  const readable = stored.filter((file) => file.key.endsWith(SUFFIX));
  const encrypted = stored.filter((file) => !file.key.endsWith(SUFFIX) && names.shown(file.key) !== null);
  const other = stored.filter((file) => !file.key.endsWith(SUFFIX) && names.shown(file.key) === null);
  if (other.length) {
    // Encrypted names this key can't read look like rclone's ("2hg60qed…"): another passphrase.
    const looksEncrypted = other.every((file) => /^[0-9a-v]+(\/[0-9a-v]+)*$/i.test(file.key));
    throw looksEncrypted && !readable.length && !encrypted.length ? wrongPassphrase(other[0].key) : notOurs(other[0].key);
  }
  if (readable.length && encrypted.length) throw notOurs(readable[0].key);

  // Folders count too: a store of empty folders has no files to go by. The top level's
  // folder names say which naming it uses: readable ones would vanish under encrypted names.
  const folders = (await inner.list("")).folders;
  const encryptedFolders = folders.filter((folder) => names.shown(folder) !== null);
  const readableFolders = folders.filter((folder) => names.shown(folder) === null);
  if (encrypted.length && readableFolders.length) throw notOurs(readableFolders[0]);
  const mode = ((): NameMode => {
    if (readable.length) return "off";
    if (encrypted.length) return "standard";
    if (readableFolders.length) return "off";
    if (encryptedFolders.length) return "standard";
    return wanted;
  })();
  const sealed = readable.length ? readable : encrypted;

  // One file with data is enough: every file in a store shares the key.
  const sample = sealed.find((file) => file.size > HEADER_SIZE) ?? sealed[0];
  if (sample) {
    const object = await inner.read(sample.key, { start: 0, end: HEADER_SIZE + BLOCK_SIZE - 1 });
    const start = await readExactly(object.stream, HEADER_SIZE + BLOCK_SIZE);
    try {
      parseHeader(start);
    } catch {
      throw notOurs(sample.key);
    }
    try {
      decryptBuffer(material.subarray(0, 32), start);
    } catch {
      throw wrongPassphrase((mode === "off" ? readableNames : names).shown(sample.key) ?? sample.key);
    }
  }
  return { encryptedFiles: sealed.length, names: mode };
}
