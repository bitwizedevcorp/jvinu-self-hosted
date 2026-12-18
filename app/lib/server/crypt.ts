import "server-only";
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { xsalsa20poly1305 } from "@noble/ciphers/salsa.js";
import { StorageUserError } from "./drivers/types";

/**
 * rclone's "crypt" file format, implemented from its documentation and source
 * (github.com/rclone/rclone, backend/crypt, MIT licence) so files stay readable by rclone:
 *
 *   header  "RCLONE\0\0" + a random 24-byte nonce                         (32 bytes)
 *   blocks  each 64 KiB of plaintext sealed with NaCl secretbox (XSalsa20-Poly1305):
 *           a 16-byte tag, then the ciphertext; the nonce counts up by one per block
 *
 * The key is scrypt(passphrase, salt, N=16384, r=8, p=1) → 80 bytes, of which the first 32
 * encrypt contents. The rest are for names, which jvinu leaves readable (rclone's
 * filename_encryption = off, where each object gets a ".bin" suffix).
 */

export const MAGIC = Buffer.from("RCLONE\x00\x00", "latin1");
const NONCE_SIZE = 24;
export const HEADER_SIZE = MAGIC.length + NONCE_SIZE;
export const BLOCK_DATA = 64 * 1024;
const TAG_SIZE = 16;
export const BLOCK_SIZE = BLOCK_DATA + TAG_SIZE;
/** rclone's salt when none is configured ("password2" left empty). */
const DEFAULT_SALT = Buffer.from([0xa8, 0x0d, 0xf4, 0x3a, 0x8f, 0xbd, 0x03, 0x08, 0xa7, 0xca, 0xb8, 0x3e, 0x58, 0x1f, 0x86, 0xb1]);
/** The suffix rclone gives encrypted objects when names aren't encrypted. */
export const SUFFIX = ".bin";

/** Bytes of key material rclone derives: the content key (32), then the name key (32) and tweak (16). */
export const KEY_MATERIAL = 80;

/**
 * All of rclone's key material for a passphrase and optional salt (rclone's "password2").
 * jvinu keeps all 80 bytes, so names could be encrypted later without asking again.
 */
export function deriveKey(passphrase: string, salt?: string): Promise<Buffer> {
  if (!passphrase) throw new Error("A passphrase is required.");
  return new Promise((resolve, reject) =>
    scrypt(passphrase, salt ? Buffer.from(salt, "utf8") : DEFAULT_SALT, KEY_MATERIAL, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) =>
      error ? reject(error) : resolve(key),
    ),
  );
}

/** The 32-byte content key out of the key material. */
export const dataKeyOf = (material: Uint8Array) => material.subarray(0, 32);

/* ---- Names: rclone's filename_encryption = standard ------------------------------------
 *
 * Each segment of a path ("Photos", "2026", "IMG 0001.jpg") is encrypted on its own, so
 * folders keep working: PKCS#7 padding to 16 bytes, then AES-256 in EME mode (a wide-block
 * mode: every output byte depends on every input byte) with the name key and the name
 * tweak, then base32 with the "extended hex" alphabet, lowercase and unpadded. The same
 * name always encrypts the same way, which is what lets a folder be found by its name.
 * Directory names are encrypted too (rclone's directory_name_encryption = true).
 */

const NAME_BLOCK = 16;
const BASE32 = "0123456789abcdefghijklmnopqrstuv";
/** Longest encrypted segment jvinu writes: most services refuse names over 255 characters. */
export const MAX_ENCRYPTED_SEGMENT = 255;

function base32Encode(data: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of data) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Null for anything that isn't canonical base32hex (case doesn't matter, as in rclone). */
function base32Decode(text: string): Uint8Array | null {
  // Lengths that can't come from whole bytes (1, 3 or 6 characters past a multiple of 8).
  if ([1, 3, 6].includes(text.length % 8)) return null;
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of text.toLowerCase()) {
    const digit = BASE32.indexOf(char);
    if (digit < 0) return null;
    value = ((value << 5) | digit) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  // The leftover bits must be zero, or two spellings would decode to the same name.
  if (value & ((1 << bits) - 1)) return null;
  return Uint8Array.from(out);
}

/** Multiplication by x in GF(2^128), little-endian, as EME defines it. */
function timesTwo(block: Uint8Array): Uint8Array {
  const out = new Uint8Array(NAME_BLOCK);
  out[0] = (block[0] << 1) & 0xff;
  if (block[15] >= 128) out[0] ^= 135;
  for (let j = 1; j < NAME_BLOCK; j++) out[j] = ((block[j] << 1) & 0xff) | (block[j - 1] >= 128 ? 1 : 0);
  return out;
}

function xor(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(NAME_BLOCK);
  for (let i = 0; i < NAME_BLOCK; i++) out[i] = a[i] ^ b[i];
  return out;
}

/**
 * One raw AES block, either way: the block function EME is built from. Node has no "raw
 * AES", so it's ECB over exactly one 16-byte block, which is the block cipher itself. ECB's
 * weakness (equal blocks give equal ciphertext) needs several blocks in one call, which this
 * never gets; the names are encrypted by EME, with PKCS#7 padding, as rclone does.
 */
function aesBlock(key: Uint8Array, block: Uint8Array, encrypt: boolean): Uint8Array {
  if (block.length !== NAME_BLOCK) throw new Error("aesBlock takes exactly one 16-byte block.");
  const cipher = encrypt ? createCipheriv("aes-256-ecb", key, null) : createDecipheriv("aes-256-ecb", key, null); // NOSONAR: one 16-byte block, the AES primitive inside EME (rclone's name encryption), not ECB over data
  cipher.setAutoPadding(false);
  return Uint8Array.from(Buffer.concat([cipher.update(block), cipher.final()]));
}

/** EME (Halevi and Rogaway), as github.com/rfjakob/eme implements it for rclone. */
function eme(key: Uint8Array, tweak: Uint8Array, input: Uint8Array, encrypt: boolean): Uint8Array {
  const m = input.length / NAME_BLOCK;
  if (!Number.isInteger(m) || m < 1 || m > NAME_BLOCK * 8) throw new Error("EME needs 1 to 128 whole blocks.");
  const block = (data: Uint8Array, j: number) => data.subarray(j * NAME_BLOCK, (j + 1) * NAME_BLOCK);
  // L_j = 2^(j+1) · AES-enc(K, 0): always the encryption direction, either way.
  const table: Uint8Array[] = [];
  let l = aesBlock(key, new Uint8Array(NAME_BLOCK), true);
  for (let j = 0; j < m; j++) table.push((l = timesTwo(l)));

  const out = new Uint8Array(input.length);
  for (let j = 0; j < m; j++) out.set(aesBlock(key, xor(block(input, j), table[j]), encrypt), j * NAME_BLOCK);
  let mp = xor(block(out, 0), tweak);
  for (let j = 1; j < m; j++) mp = xor(mp, block(out, j));
  const mc = aesBlock(key, mp, encrypt);
  let mask = xor(mp, mc);
  for (let j = 1; j < m; j++) {
    mask = timesTwo(mask);
    out.set(xor(block(out, j), mask), j * NAME_BLOCK);
  }
  let first = xor(mc, tweak);
  for (let j = 1; j < m; j++) first = xor(first, block(out, j));
  out.set(first, 0);
  for (let j = 0; j < m; j++) out.set(xor(aesBlock(key, block(out, j), encrypt), table[j]), j * NAME_BLOCK);
  return out;
}

export type NameCipher = {
  /** One plaintext segment → its stored form. "" stays "". */
  encrypt(segment: string): string;
  /** One stored segment → its plaintext, or null if this key didn't write it. */
  decrypt(segment: string): string | null;
};

/** rclone's standard name encryption for this key material (all 80 bytes). */
export function nameCipher(material: Uint8Array): NameCipher {
  if (material.length < KEY_MATERIAL) throw new Error("Name encryption needs the full key material.");
  const key = material.subarray(32, 64);
  const tweak = material.subarray(64, 80);
  return {
    encrypt(segment) {
      if (!segment) return "";
      const plain = Buffer.from(segment, "utf8");
      const pad = NAME_BLOCK - (plain.length % NAME_BLOCK);
      const padded = Buffer.concat([plain, Buffer.alloc(pad, pad)]);
      return base32Encode(eme(key, tweak, padded, true));
    },
    decrypt(segment) {
      if (!segment) return "";
      const raw = base32Decode(segment);
      if (!raw || raw.length === 0 || raw.length % NAME_BLOCK || raw.length > NAME_BLOCK * 128) return null;
      const padded = eme(key, tweak, raw, false);
      const pad = padded[padded.length - 1];
      if (pad < 1 || pad > NAME_BLOCK || padded.subarray(padded.length - pad).some((byte) => byte !== pad)) return null;
      const plain = Buffer.from(padded.subarray(0, padded.length - pad));
      const text = plain.toString("utf8");
      // Not valid UTF-8, or a "/" inside a name: not something rclone or jvinu wrote.
      return Buffer.from(text, "utf8").equals(plain) && !text.includes("/") ? text : null;
    },
  };
}

/** The 32-byte content key for a passphrase, as rclone derives it. */
export async function deriveDataKey(passphrase: string, salt?: string): Promise<Buffer> {
  return Buffer.from(dataKeyOf(await deriveKey(passphrase, salt)));
}

/** Ciphertext size for `size` bytes of plaintext. */
export function encryptedSize(size: number): number {
  const blocks = Math.floor(size / BLOCK_DATA);
  const residue = size % BLOCK_DATA;
  return HEADER_SIZE + blocks * BLOCK_SIZE + (residue ? TAG_SIZE + residue : 0);
}

/** Plaintext size for `size` bytes of ciphertext; null if no valid file has that size. */
export function decryptedSize(size: number): number | null {
  const body = size - HEADER_SIZE;
  if (body < 0) return null;
  const blocks = Math.floor(body / BLOCK_SIZE);
  let residue = body % BLOCK_SIZE;
  if (residue) {
    residue -= TAG_SIZE;
    if (residue <= 0) return null;
  }
  return blocks * BLOCK_DATA + residue;
}

/** The nonce for block `index`: the file's nonce plus `index`, little-endian with carry. */
function nonceFor(base: Uint8Array, index: number): Uint8Array {
  const nonce = Uint8Array.from(base);
  let carry = index;
  for (let i = 0; i < nonce.length && carry > 0; i++) {
    const sum = nonce[i] + (carry % 256);
    nonce[i] = sum & 0xff;
    carry = Math.floor(carry / 256) + (sum >> 8);
  }
  return nonce;
}

const badFile = () =>
  new StorageUserError("This file couldn't be decrypted: wrong passphrase, or it wasn't encrypted with this connection's key.", 422);

function seal(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Uint8Array {
  return xsalsa20poly1305(key, nonce).encrypt(plaintext);
}

function open(key: Uint8Array, nonce: Uint8Array, block: Uint8Array): Uint8Array {
  try {
    return xsalsa20poly1305(key, nonce).decrypt(block);
  } catch {
    throw badFile();
  }
}

/** Reads a 32-byte header; returns the file's nonce. */
export function parseHeader(header: Uint8Array): Uint8Array {
  if (header.length < HEADER_SIZE || !Buffer.from(header.subarray(0, MAGIC.length)).equals(MAGIC)) throw badFile();
  return header.slice(MAGIC.length, HEADER_SIZE);
}

/** Small writes: the whole file at once. */
export function encryptBuffer(key: Uint8Array, plaintext: Uint8Array): Uint8Array {
  const nonce = randomBytes(NONCE_SIZE);
  const out = new Uint8Array(encryptedSize(plaintext.length));
  out.set(MAGIC, 0);
  out.set(nonce, MAGIC.length);
  let offset = HEADER_SIZE;
  for (let index = 0, start = 0; start < plaintext.length; index++, start += BLOCK_DATA) {
    const sealed = seal(key, nonceFor(nonce, index), plaintext.subarray(start, start + BLOCK_DATA));
    out.set(sealed, offset);
    offset += sealed.length;
  }
  return out;
}

/** Small reads: a whole file (header included) at once. */
export function decryptBuffer(key: Uint8Array, file: Uint8Array): Uint8Array {
  const nonce = parseHeader(file);
  if (decryptedSize(file.length) === null) throw badFile();
  const out: Uint8Array[] = [];
  for (let index = 0, offset = HEADER_SIZE; offset < file.length; index++, offset += BLOCK_SIZE) {
    out.push(open(key, nonceFor(nonce, index), file.subarray(offset, offset + BLOCK_SIZE)));
  }
  return Buffer.concat(out);
}

/** Collects a stream into exact `size`-byte pieces (the last may be shorter). */
async function* pieces(source: ReadableStream<Uint8Array>, size: number): AsyncGenerator<Uint8Array> {
  const reader = source.getReader();
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      pending.push(value);
      pendingBytes += value.byteLength;
      while (pendingBytes >= size) {
        const joined = Buffer.concat(pending, pendingBytes);
        yield joined.subarray(0, size);
        const rest = joined.subarray(size);
        pending = rest.length ? [rest] : [];
        pendingBytes = rest.length;
      }
    }
    if (pendingBytes) yield Buffer.concat(pending, pendingBytes);
  } finally {
    reader.releaseLock();
  }
}

/** Uploads: plaintext in, ciphertext out, one 64 KiB block at a time. */
export function encryptStream(key: Uint8Array, source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const nonce = randomBytes(NONCE_SIZE);
  const blocks = pieces(source, BLOCK_DATA);
  let index = 0;
  let headerSent = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!headerSent) {
        headerSent = true;
        controller.enqueue(Buffer.concat([MAGIC, nonce]));
        return;
      }
      const { value, done } = await blocks.next();
      if (done) return controller.close();
      controller.enqueue(seal(key, nonceFor(nonce, index++), value));
    },
    async cancel(reason) {
      await blocks.return(undefined);
      await source.cancel(reason).catch(() => {});
    },
  });
}

/**
 * Downloads: ciphertext blocks in (starting at block `firstBlock`), plaintext out —
 * skipping `skip` bytes of the first block and stopping after `take` bytes (for ranges).
 * Cancelling the result cancels the upstream read.
 */
export function decryptBlocks(
  key: Uint8Array,
  nonce: Uint8Array,
  source: ReadableStream<Uint8Array>,
  firstBlock: number,
  skip = 0,
  take = Number.POSITIVE_INFINITY,
): ReadableStream<Uint8Array> {
  const blocks = pieces(source, BLOCK_SIZE);
  let index = firstBlock;
  let toSkip = skip;
  let left = take;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (left <= 0) {
        await blocks.return(undefined);
        await source.cancel().catch(() => {});
        return controller.close();
      }
      const { value, done } = await blocks.next();
      if (done) return controller.close();
      if (value.length <= TAG_SIZE) throw badFile();
      let plain = open(key, nonceFor(nonce, index++), value);
      if (toSkip) {
        plain = plain.subarray(Math.min(toSkip, plain.length));
        toSkip = 0;
      }
      if (plain.length > left) plain = plain.subarray(0, left);
      left -= plain.length;
      if (plain.length) controller.enqueue(plain);
    },
    async cancel(reason) {
      await blocks.return(undefined);
      await source.cancel(reason).catch(() => {});
    },
  });
}

/** Splits the header off a stream that starts at byte 0. */
export async function splitHeader(source: ReadableStream<Uint8Array>): Promise<{ nonce: Uint8Array; rest: ReadableStream<Uint8Array> }> {
  const reader = source.getReader();
  const head: Uint8Array[] = [];
  let length = 0;
  while (length < HEADER_SIZE) {
    const { value, done } = await reader.read();
    if (done) break;
    head.push(value);
    length += value.byteLength;
  }
  const joined = Buffer.concat(head, length);
  const nonce = parseHeader(joined);
  const leftover = joined.subarray(HEADER_SIZE);
  const rest = new ReadableStream<Uint8Array>({
    start(controller) {
      if (leftover.length) controller.enqueue(new Uint8Array(leftover));
    },
    async pull(controller) {
      const { value, done } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => {});
    },
  });
  return { nonce, rest };
}
