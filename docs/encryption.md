# Encryption

jvinu offers two kinds of encryption. They protect against different things, and you can
use both on the same connection.

| | Provider encryption at rest | jvinu encryption |
| --- | --- | --- |
| Who holds the key | The provider | You (a passphrase); this server keeps a sealed copy |
| Protects against | Lost or stolen disks at the provider | The provider, or anyone with access to the bucket, reading your files |
| The provider can read your files | Yes | No: it only ever stores ciphertext |
| Direct and signed links | Work as usual | Not possible: files are served through jvinu |
| Can be turned on later | Yes, for new uploads | No: chosen when you connect |

## Provider encryption at rest

Most clouds encrypt everything they store, always: Azure, Google Cloud, Oracle, Cloudflare
R2 and Wasabi. On Amazon S3 and Backblaze B2 it is an option (SSE-S3 or SSE-B2, with keys
the provider manages). Switch it on under **Settings** (the gear icon on a connection) →
**Encryption at rest**. From then on, every upload and copy made through jvinu asks for
it. Files that are already stored keep whatever encryption they had. The inspector shows
each file's status.

This protects the provider's disks. It does not keep your files from the provider itself.

## jvinu encryption

Choose it when you connect: under **How should jvinu store your files?**, pick **Protected**
(the other choice, **Plain**, stores files as they are). jvinu then encrypts
every file on this server before uploading it, and decrypts it on the way back. Unless you
untick **Encrypt file and folder names too**, it encrypts their names as well. The bucket
only ever holds ciphertext. Everything else works as before: browsing, previews, video
seeking, search, thumbnails, copies, moves and analytics.

The format is [rclone crypt](https://rclone.org/crypt/), so the files are not locked into
jvinu. rclone can read what jvinu writes, and jvinu can read what rclone writes.

▶ **[Watch it in under a minute](../public/media/jvinu-encryption.mp4)**. The video
connects a bucket with a passphrase and uploads a few files. It then opens the same bucket
without the passphrase, where only ciphertext is visible, and decrypts the files with
rclone.

### Before you start

- **Lose the passphrase, lose the files.** Nobody can reset it: not jvinu, and not your
  provider. This server keeps a sealed copy of the key, so day to day you never type the
  passphrase again. But if the server's data or `JVINU_SECRET` is lost, the passphrase is
  the only way back in, through jvinu or rclone. Write it down somewhere safe.
- **Use an empty bucket** (or an empty folder, on Dropbox and OneDrive). An encrypted
  connection only shows the files it can decrypt, so jvinu refuses a bucket that already
  holds unencrypted files rather than hide them from you.
- **Choose a passphrase of at least 12 characters.** A few unrelated words work well.
- **With names encrypted, keep names under about 140 characters.** An encrypted name is
  longer than the original, and most providers refuse names over 255 characters. jvinu
  says so when a name is too long, rather than fail half-way.
- **It's set for good.** The passphrase can't be changed, and encryption can't be turned
  off on that connection. rclone has the same rule, because the key comes from the
  passphrase. To move to a new passphrase, connect a new empty bucket and copy the files
  across.

### Recovery kit

Once you've typed the passphrase twice, **Download recovery kit** saves a text file with the
passphrase, the connection's details and the rclone commands that read your files without
jvinu. Your browser builds the file itself: the passphrase isn't sent anywhere new. Print it,
keep it somewhere safe and offline, then delete the download. Anyone with the kit and access
to the bucket can read your files.

### Test your passphrase

A connection's **Settings** (the gear icon) → **jvinu encryption** → **Test your passphrase**
checks a passphrase against the connection's key, while this server can still read the
files. Nothing is saved. A match offers the recovery kit again. Wrong tries back off per
connection, as wrong share-link passwords do: after five, each one doubles the wait, up to
15 minutes.

### Encrypting files you already have

Protected needs an empty bucket, because an encrypted connection only shows the files it
can decrypt. To protect files you already have:

1. Connect a **new, empty** bucket (or folder) as **Protected**, and download its recovery kit.
2. In the connection that holds the files, select them, or whole folders, and **copy** them
   to the new connection. jvinu encrypts each file on the way.
3. Use **Compare** on the two to check that every file arrived.
4. Only then delete the originals, or the old bucket, if you no longer want an unencrypted
   copy at the provider.

### What stays visible

With names encrypted, which is the default for new connections, the provider sees a tree of
meaningless names such as `2hg60qedesor3egoruk7j32r54`. It can still see:

- how many files and folders there are, and which folder each is in;
- roughly how **long** each name is, and roughly how **large** each file is (encryption
  adds 32 bytes per file, plus 16 bytes per 64 KiB);
- when files were **uploaded or changed**.

The same name always encrypts the same way under one passphrase. That is what lets a folder
be found by its name, and it also means the provider can tell that two files have the same
name, though not what it is.

With names left readable (connections made before names could be encrypted, or with the
option unticked), the provider also sees every file and folder **name**, stored as it is
plus a `.bin` suffix. A connection keeps its setting for good: to encrypt the names of an
existing connection, connect a new empty bucket with names encrypted and copy the files
across.

### What changes in the app

- **No direct links.** The provider can't serve files it can't read, so previews, downloads
  and share links all stream through jvinu. A public base URL (CDN) doesn't apply to an
  encrypted connection.
- **Sizes are shown decrypted.** Your bill is based on the stored size, which is about
  0.02% larger.
- **Thumbnails** are cached on this server's disk, as on any connection. For an encrypted
  connection, the cache is sealed with the connection's key, so a copy of the data
  directory shows nothing of your files.

### Where the key lives

When you connect, jvinu derives the key from your passphrase, as rclone does: scrypt with
N=16384, r=8, p=1. It keeps only the derived key, never the passphrase. The key is stored
in the database, sealed with AES-256-GCM under a key derived from `JVINU_SECRET`, and
bound to that one connection. Someone with a copy of the database but not the secret can't
open it.

While jvinu runs, the key is in its memory. Anyone who controls the jvinu server can read
your files. This feature protects you from the storage provider, not from your own server.

### Already using rclone crypt?

jvinu can connect a bucket that rclone already encrypts, with rclone's default settings
(names encrypted: `filename_encryption = standard`, `directory_name_encryption = true`) or
with names left readable (`filename_encryption = off`, `directory_name_encryption = false`).

When connecting, tick **rclone already encrypts this bucket**. Enter the same password and,
if you set one, the salt (rclone's `password2`). jvinu looks at the files already there,
uses the same naming as rclone did, and opens one of them first. It refuses the connection
if the passphrase doesn't decrypt it.

Not supported: rclone's `obfuscate` name mode, the `base64` and `base32768` name encodings,
and `directory_name_encryption = false` together with `standard`.

### Reading your files without jvinu

You need [rclone](https://rclone.org/downloads/) and the passphrase. First set up a remote
for the storage itself (the provider's [rclone page](https://rclone.org/overview/)
explains the options). Then add a crypt remote on top of it.

With names encrypted (the connection's settings say which), rclone's defaults are right:

```bash
rclone config create mycloud s3 provider=AWS access_key_id=… secret_access_key=… region=eu-west-1
rclone config create my-vault crypt remote=mycloud:my-bucket password='your passphrase' --obscure
```

With names readable, say so:

```bash
rclone config create my-vault crypt \
  remote=mycloud:my-bucket \
  filename_encryption=off \
  directory_name_encryption=false \
  password='your passphrase' --obscure
```

Add `password2='your salt'` (before `--obscure`) only if you gave jvinu a salt.
`--obscure` makes rclone store the passphrase in its config the way it expects. Without the
flag, rclone has to guess whether the value is already obscured, and a long passphrase can
fool it.

The result in `rclone.conf`, for names readable (with names encrypted, the two
`filename_…` and `directory_…` lines aren't there):

```ini
[my-vault]
type = crypt
remote = mycloud:my-bucket
filename_encryption = off
directory_name_encryption = false
password = <your passphrase, obscured>
```

Then:

```bash
rclone ls my-vault:                    # names and sizes, decrypted
rclone copy my-vault: ./restored       # every file, decrypted
rclone cat my-vault:photos/cat.jpg > cat.jpg
```

For Dropbox, the remote is the connection's folder: `remote = dropbox:Photos`.

### Under the hood

The file format follows rclone's:

- **Header:** each file begins with `RCLONE\0\0` and a random 24-byte nonce.
- **Blocks:** the contents follow in blocks of 64 KiB. Each block is sealed with NaCl
  secretbox (XSalsa20-Poly1305), and the nonce counts up by one per block.
- **Tampering:** a changed byte fails authentication, so a tampered file is refused rather
  than shown.
- **Byte ranges:** a range read, as when a video seeks, fetches only the blocks it needs.
- **Names:** each part of a path is encrypted on its own: padded to 16 bytes (PKCS#7),
  encrypted with AES-256 in EME mode (a wide-block mode, so every output byte depends on
  every input byte) under the name key and tweak derived with the content key, then written
  in lowercase base32. This is rclone's `standard` mode.

The implementation is jvinu's own, written from rclone's format documentation. It is
tested against files and names made by rclone 1.75, and against rclone itself, in both
directions, with names readable and encrypted.

To run those tests locally:

```bash
docker compose --profile floci up -d
JVINU_TEST_RCLONE=1 npm test     # needs Docker; pulls rclone/rclone:1.75
```
