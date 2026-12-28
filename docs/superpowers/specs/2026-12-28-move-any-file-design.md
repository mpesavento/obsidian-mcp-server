# vault_move for any file type — design (short)

**Why:** ChatGPT (via the vault connector) tried to move a PNG and got
`INVALID_EXTENSION`. Moving is a filesystem operation; it should not need the
content rules (".md only") that apply to reading and editing notes. The vault
holds ~110 non-md files (png, svg, jpg, csv, py, ...). Approved by Mike 2026-12-28.

## Goals
- `vault_move` moves/renames any regular file inside the vault, byte-for-byte (`fs.rename`, contents never read).
- Destination directories are created; no overwrite; no traversal; excluded dirs (`.obsidian`, `.trash`, `.git`, `node_modules`) still refused; `dry_run` kept; protected zones (`LINK_REWRITE_SKIP`) kept.
- Link rewriting covers assets: `![[img.png]]`, `[[doc.pdf|x]]`, `![](assets/img.png)`, `[x](../file.pdf)`, in bare-name, vault-path, suffix and relative forms; ambiguous ones reported, not guessed.

## Non-goals
- Read/write/edit of non-md files (stay `.md`-only).
- Moving directories.
- Rewriting HTML `<img src>` or plain-string frontmatter (`cover: img.png`): notes that mention the moved asset's file name without a recognized link are listed in a warning instead.

## Decisions
- **Extension is kept.** A non-md file keeps its extension (case-insensitive) — `x.png → y.png` ok, `x.png → x.jpg` refused (`INVALID_EXTENSION`). A `.md` source stays `.md`; an extensionless path still means `.md`.
- **Symlinks and directories refused** as sources (`NOT_A_FILE`). The real path of the source's and destination's nearest existing ancestor must be inside the vault's real path, so a symlinked folder cannot carry a file out.
- **Resolution:** the path universe for resolving links is now every file in the vault (notes and assets); only `.md` files are scanned and edited. A link with a non-md extension resolves to that exact file first, then to `<link>.md` (so `[[foo.v2]]` still finds `foo.v2.md`).
- Side effect (fix): a moved note's own relative embeds of images (`![[../img/a.png]]`) are now adjusted; before, they broke.

## Approaches considered
1. **Separate move validator + generalize links.ts resolution (chosen).** Small, keeps one move code path for notes and assets.
2. A second `vault_move_file` tool. Rejected: two tools for one operation, and clients would pick the wrong one.
3. Relax `validateFilePath` globally. Rejected: would open read/write to binaries.

## Review follow-ups (same day)
- Excluded-dir check is case-insensitive in every validator (APFS: `.OBSIDIAN` == `.obsidian`); moves also refuse any hidden (dot) segment.
- `from_path` is mapped to its on-disk case before link resolution.
- Mention warning fires when a note names the file more times than it has recognized links to it (catches HTML, `(<angle>)`, titled links even when other links were rewritten).
- Markdown links resolve Obsidian's bare shortest-path form; bare names compete only within their kind (note vs attachment).
- The final move is hard-link + unlink, so a destination created mid-scan is never clobbered.
- Left as is: protected zones guard link edits, not moves (pre-existing); non-space percent-escapes come back decoded.

## Protected paths (Mike, 2026-12-28)
- New `MOVE_PROTECTED_PATHS` (globs, case-insensitive, default empty): `vault_move` refuses a source or destination that matches (`PROTECTED_PATH`), including in dry runs, and never rewrites links inside matching notes.
- `LINK_REWRITE_SKIP` keeps its meaning (skip link edits only), but its default is now empty. The repo must not encode any one vault's folder structure. Deployments name their own folders in `.env`.
