/**
 * The recovery kit holds what's needed to read an encrypted connection without jvinu: the
 * passphrase, and rclone commands that work when pasted into a shell, whatever the
 * passphrase contains.
 */
import { describe, expect, it } from "vitest";
import { recoveryKitFileName, recoveryKitText, remotePath, shellQuote } from "../app/lib/recovery-kit";

const base = {
  connectionName: "Family photos",
  provider: "Amazon S3",
  place: "bucket",
  bucket: "family-photos",
  passphrase: "correct horse battery staple",
  createdAt: new Date("2026-12-20T10:00:00Z"),
};

describe("recovery kit", () => {
  it("names encrypted: rclone's defaults, the passphrase and the bucket", () => {
    const text = recoveryKitText({ ...base, names: "encrypted" });
    expect(text).toContain("Passphrase:  correct horse battery staple");
    expect(text).toContain("Made:        2026-12-20");
    expect(text).toContain("rclone config create jvinu-vault crypt");
    expect(text).toContain("remote='mycloud:family-photos'");
    expect(text).toContain("password='correct horse battery staple'");
    expect(text).toContain("--obscure");
    expect(text).not.toContain("filename_encryption=off");
    expect(text).not.toContain("password2=");
  });

  it("names readable: says so to rclone", () => {
    const text = recoveryKitText({ ...base, names: "readable" });
    expect(text).toContain("filename_encryption=off");
    expect(text).toContain("directory_name_encryption=false");
  });

  it("rclone's own store: keeps the remote it already has, with its salt", () => {
    const text = recoveryKitText({ ...base, names: "rclone", salt: "pepper" });
    expect(text).toContain("Salt:        pepper");
    expect(text).toContain("Use the rclone crypt remote you already have");
    expect(text).not.toContain("rclone config create jvinu-vault");
  });

  it("adds the salt as password2", () => {
    expect(recoveryKitText({ ...base, names: "encrypted", salt: "pepper" })).toContain("password2='pepper'");
  });

  it("quotes passphrases with quotes and shell characters safely", () => {
    expect(shellQuote("it's $HOME `x`")).toBe(`'it'\\''s $HOME \`x\`'`);
    const text = recoveryKitText({ ...base, names: "encrypted", passphrase: "don't $tell" });
    expect(text).toContain(`password='don'\\''t $tell'`);
  });

  it("uses a folder path without its leading slash", () => {
    expect(remotePath("/Photos/2026")).toBe("mycloud:Photos/2026");
    expect(remotePath("bucket")).toBe("mycloud:bucket");
  });

  it("makes a safe file name", () => {
    expect(recoveryKitFileName("Family photos (S3)!")).toBe("jvinu-recovery-kit-family-photos-s3.txt");
    expect(recoveryKitFileName("???")).toBe("jvinu-recovery-kit.txt");
  });
});
