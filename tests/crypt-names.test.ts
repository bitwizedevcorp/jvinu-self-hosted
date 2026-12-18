/**
 * rclone's standard name encryption: names encrypt exactly as rclone 1.75 encrypts them
 * (the expected values come from `rclone cryptdecode --reverse`), decrypt back, and
 * anything this key didn't write is recognised as such. With JVINU_TEST_RCLONE=1 and
 * Docker, rclone itself reads a folder tree jvinu encrypted, and jvinu reads one rclone did.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dataKeyOf, decryptBuffer, deriveKey, encryptBuffer, nameCipher } from "../app/lib/server/crypt";
import { checkEncryptedBucket, cryptDriver } from "../app/lib/server/drivers/crypt";
import { memoryDriver } from "./memory-driver";

const PASSPHRASE = "correct horse battery staple";

// rclone 1.75: RCLONE_CONFIG_C_TYPE=crypt, PASSWORD=obscure(PASSPHRASE), default settings.
const RCLONE: [string, string][] = [
  ["hello.txt", "2hg60qedesor3egoruk7j32r54"],
  ["a", "ec246hukqi06hebpl4i8l4e250"],
  ["exactly16bytes!!", "v2g06e8ej5fca0ct4vqf07m3ptbfhd9qq4o2snqqkn62aot9j76g"],
  ["Photos", "7c7ppe4jkq0ej5qh8mnekn7qk0"],
  ["2026", "mshr9f8uf64seeopcbja7hsd6c"],
  ["IMG 0001.jpg", "08t6ahai6lpfabvq231k1r4jnk"],
  ["ünïcødé 名前.pdf", "6880j3me0cjd9lokktpl7k8v686g3443iplinn4bm8kagh1d1mo0"],
  [
    "x".repeat(100),
    "ojjf0ctqbjnvpgj51lh3vcerpif3fh2qfukrr359kms1qaepms47mtce0iahj9lccabq61pgnpobi7bm7ikf672llukfg3ar37f876ickn2fr3acighq1jqd7q6r077okoip69am3tsg1rn49ueuttga8fhi1iv6a3haet5515gcc3h4jh70",
  ],
];
// The same with rclone's salt (password2) set to "pepper".
const RCLONE_SALTED: [string, string][] = [
  ["hello.txt", "66929haqma6b07p9veimhaop2s"],
  ["Photos", "3mnfm5bsg56ful4cednam7bfd4"],
  ["2026", "eq9nirvktnkafm84qb88ngdvog"],
  ["IMG 0001.jpg", "ddf51chijbr9m3r9nbn59bq72o"],
];

describe("rclone name encryption", async () => {
  const names = nameCipher(await deriveKey(PASSPHRASE));

  it.each(RCLONE)("encrypts “%s” as rclone does", (plain, encrypted) => {
    expect(names.encrypt(plain)).toBe(encrypted);
    expect(names.decrypt(encrypted)).toBe(plain);
  });

  it("uses rclone's salt the way rclone does", async () => {
    const salted = nameCipher(await deriveKey(PASSPHRASE, "pepper"));
    for (const [plain, encrypted] of RCLONE_SALTED) {
      expect(salted.encrypt(plain)).toBe(encrypted);
      expect(salted.decrypt(encrypted)).toBe(plain);
    }
  });

  it("reads names whatever their case, as rclone does", () => {
    expect(names.decrypt("2HG60QEDESOR3EGORUK7J32R54")).toBe("hello.txt");
  });

  it("leaves an empty segment empty", () => {
    expect(names.encrypt("")).toBe("");
    expect(names.decrypt("")).toBe("");
  });

  it("round-trips names of every length up to rclone's limit", () => {
    for (let length = 1; length <= 200; length += 7) {
      const plain = "é".repeat(length).slice(0, length);
      expect(names.decrypt(names.encrypt(plain))).toBe(plain);
    }
  });

  it("recognises names it didn't write", async () => {
    const other = nameCipher(await deriveKey("a different passphrase entirely"));
    expect(other.decrypt(names.encrypt("hello.txt"))).toBeNull();
    for (const stranger of ["hello.txt", "README.md", "not base32!", "zzzz", "0", "2hg60qedesor3egoruk7j32r5", "2hg60qedesor3egoruk7j32r55"]) {
      expect(names.decrypt(stranger)).toBeNull();
    }
  });

  it("gives the same name the same stored form, so folders can be found", () => {
    expect(names.encrypt("Photos")).toBe(names.encrypt("Photos"));
    expect(names.encrypt("Photos")).not.toBe(names.encrypt("photos"));
  });

  it.runIf(process.env.JVINU_TEST_RCLONE === "1")(
    "reads what rclone writes, and rclone reads what jvinu writes, names and all",
    async () => {
      const material = await deriveKey(PASSPHRASE);
      const key = dataKeyOf(material);
      const files: Record<string, Buffer> = {
        "Photos/2026/IMG 0001.jpg": Buffer.from("a photo, as far as anyone can tell"),
        "Documents/taxes ünïcødé 名前.pdf": Buffer.alloc(200_000, 7),
        "empty.txt": Buffer.alloc(0),
      };
      const image = "rclone/rclone:1.75";
      const obscured = execFileSync("docker", ["run", "--rm", image, "obscure", PASSPHRASE]).toString().trim();
      const rclone = (dir: string, args: string[]) =>
        execFileSync(
          "docker",
          [
            "run", "--rm", "-v", `${dir}:/data`,
            "-e", "RCLONE_CONFIG_SECRET_TYPE=crypt",
            "-e", "RCLONE_CONFIG_SECRET_REMOTE=/data/store",
            "-e", `RCLONE_CONFIG_SECRET_PASSWORD=${obscured}`,
            image, ...args,
          ],
          { maxBuffer: 16 * 1024 * 1024 },
        );

      // jvinu → rclone: the tree as jvinu stores it, opened by rclone.
      const ours = mkdtempSync(path.join(tmpdir(), "jvinu-names-"));
      for (const [name, plain] of Object.entries(files)) {
        const stored = path.join(ours, "store", ...name.split("/").map((segment) => names.encrypt(segment)));
        mkdirSync(path.dirname(stored), { recursive: true });
        writeFileSync(stored, encryptBuffer(key, plain));
      }
      expect(rclone(ours, ["lsf", "-R", "--files-only", "secret:"]).toString().trim().split("\n").sort()).toEqual(Object.keys(files).sort());
      for (const [name, plain] of Object.entries(files)) expect(rclone(ours, ["cat", `secret:${name}`]).equals(plain)).toBe(true);

      // rclone → jvinu: rclone encrypts a plain tree; every stored name and file opens here.
      const theirs = mkdtempSync(path.join(tmpdir(), "rclone-names-"));
      for (const [name, plain] of Object.entries(files)) {
        mkdirSync(path.join(theirs, "plain", path.dirname(name)), { recursive: true });
        writeFileSync(path.join(theirs, "plain", name), plain);
      }
      rclone(theirs, ["copy", "/data/plain", "secret:"]);
      const found: Record<string, Buffer> = {};
      const walk = (dir: string, prefix: string[]) => {
        for (const entry of readdirSync(dir)) {
          const full = path.join(dir, entry);
          const plainName = names.decrypt(entry);
          expect(plainName, entry).not.toBeNull();
          if (statSync(full).isDirectory()) walk(full, [...prefix, plainName!]);
          else found[[...prefix, plainName!].join("/")] = Buffer.from(decryptBuffer(key, readFileSync(full)));
        }
      };
      walk(path.join(theirs, "store"), []);
      expect(Object.keys(found).sort()).toEqual(Object.keys(files).sort());
      for (const [name, plain] of Object.entries(files)) expect(found[name].equals(plain), name).toBe(true);
    },
    180_000,
  );

  describe("connecting a store that holds only folders", async () => {
    const material = await deriveKey(PASSPHRASE);
    const key = dataKeyOf(material);
    const empty = new Uint8Array(0);

    it("keeps readable names for a store of readable empty folders, whatever is asked", async () => {
      const raw = memoryDriver();
      await raw.write("Albums/", empty);
      await raw.write("Albums/2024/", empty);
      await expect(checkEncryptedBucket(raw, material, "bucket", "standard")).resolves.toEqual({ encryptedFiles: 0, names: "off" });
      // Connected that way, the folders are still there.
      expect((await cryptDriver(raw, key).list("")).folders).toEqual(["Albums/"]);
    });

    it("keeps encrypted names for a store of encrypted empty folders", async () => {
      const raw = memoryDriver();
      await cryptDriver(raw, key, names).write("Albums/", empty);
      await expect(checkEncryptedBucket(raw, material, "bucket", "off")).resolves.toEqual({ encryptedFiles: 0, names: "standard" });
      expect((await cryptDriver(raw, key, names).list("")).folders).toEqual(["Albums/"]);
    });

    it("refuses readable folders beside files with encrypted names: they'd vanish", async () => {
      const raw = memoryDriver();
      await cryptDriver(raw, key, names).write("note.txt", new TextEncoder().encode("hi"));
      await raw.write("Albums/", empty);
      await expect(checkEncryptedBucket(raw, material, "bucket", "standard")).rejects.toMatchObject({ status: 409 });
    });

    it("takes what was asked for in a store with nothing in it", async () => {
      await expect(checkEncryptedBucket(memoryDriver(), material, "bucket", "standard")).resolves.toEqual({ encryptedFiles: 0, names: "standard" });
      await expect(checkEncryptedBucket(memoryDriver(), material, "bucket", "off")).resolves.toEqual({ encryptedFiles: 0, names: "off" });
    });
  });
});
