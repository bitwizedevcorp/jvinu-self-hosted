/**
 * The recovery kit: a plain-text sheet with an encrypted connection's passphrase and the
 * rclone steps that read its files without jvinu. It is built in the browser and saved
 * straight to the user's computer, so the passphrase never travels anywhere new.
 *
 * Lose the passphrase and the files are gone, so the kit is offered whenever the
 * passphrase is at hand: when connecting, and after "Test your passphrase" succeeds.
 */

export type KitNames = "encrypted" | "readable" | "rclone";

export type RecoveryKitInput = {
  connectionName: string;
  /** The provider's name, e.g. "Amazon S3". */
  provider: string;
  /** "bucket", "container" or "folder". */
  place: string;
  bucket: string;
  /** How names are stored; "rclone" when rclone already encrypted the store (its naming is kept). */
  names: KitNames;
  passphrase: string;
  /** rclone's password2, if one was set. */
  salt?: string;
  createdAt: Date;
};

/** A word in single quotes for a POSIX shell: ' becomes '\''. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The rclone remote path for the store: "mycloud:bucket", or the folder without its leading slash. */
export function remotePath(bucket: string): string {
  return `mycloud:${bucket.replace(/^\/+/, "")}`;
}

export function recoveryKitText(input: RecoveryKitInput): string {
  const { connectionName, provider, place, bucket, names, passphrase, salt, createdAt } = input;
  const date = createdAt.toISOString().slice(0, 10);
  const lines: string[] = [];
  const push = (...more: string[]) => lines.push(...more);

  push(
    "jvinu recovery kit",
    "==================",
    "",
    "Keep this somewhere safe and offline: print it, then delete the download.",
    `Anyone with this sheet and access to the ${place} can read your files.`,
    "",
    `Connection:  ${connectionName}`,
    `Storage:     ${provider}, ${place} "${bucket}"`,
    `Made:        ${date}`,
    `Names:       ${
      names === "encrypted" ? "encrypted" : names === "readable" ? "readable (each stored with a .bin suffix)" : "as your rclone crypt remote stores them"
    }`,
    "Format:      rclone crypt",
    "",
    `Passphrase:  ${passphrase}`,
  );
  if (salt) push(`Salt:        ${salt}   (rclone's password2)`);
  push(
    "",
    "Why this matters",
    "----------------",
    `- Nobody can reset the passphrase: not jvinu, and not ${provider}.`,
    "- The jvinu server keeps a sealed copy of the key. If its data or JVINU_SECRET is",
    "  lost, this passphrase is the only way back to your files.",
    "",
    "Read your files without jvinu",
    "-----------------------------",
    "1. Install rclone: https://rclone.org/downloads/",
    `2. Set up a remote called "mycloud" for the storage itself (${provider}).`,
    "   The options for each provider: https://rclone.org/overview/",
  );
  if (names === "rclone") {
    push("3. Use the rclone crypt remote you already have for this store, with the passphrase above.");
  } else {
    const args = [`remote=${shellQuote(remotePath(bucket))}`];
    if (names === "readable") args.push("filename_encryption=off", "directory_name_encryption=false");
    args.push(`password=${shellQuote(passphrase)}`);
    if (salt) args.push(`password2=${shellQuote(salt)}`);
    push(
      "3. Add the encrypted layer on top of it:",
      "",
      `   rclone config create jvinu-vault crypt \\`,
      ...args.map((arg) => `     ${arg} \\`),
      "     --obscure",
      "",
      "   (--obscure makes rclone store the passphrase the way it expects.)",
    );
  }
  push(
    "4. Read and restore:",
    "",
    "   rclone ls jvinu-vault:                 # names and sizes, decrypted",
    "   rclone copy jvinu-vault: ./restored    # every file, decrypted",
    "",
    "More: https://github.com/bitwizedevcorp/jvinu-self-hosted/blob/main/docs/encryption.md",
    "",
  );
  return lines.join("\n");
}

/** A file name for the kit, from the connection's name. */
export function recoveryKitFileName(connectionName: string): string {
  const slug = connectionName
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 40);
  return `jvinu-recovery-kit${slug ? `-${slug}` : ""}.txt`;
}

/** Saves text as a file on the user's computer. Browser only. */
export function downloadText(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
