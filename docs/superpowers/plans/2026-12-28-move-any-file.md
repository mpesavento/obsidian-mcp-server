# vault_move for any file type — plan

Spec: `docs/superpowers/specs/2026-12-28-move-any-file-design.md`. Executed natively, one reviewer at the end.

1. **links.ts** — `resolveLink`: candidate targets `[lp]` then `[lp + ".md"]` when `lp` has a non-md extension; `[lp]` for `.md`; `[lp + ".md"]` otherwise. Markdown links: accept any file extension (not only `.md`); build new targets with `relativeLink(sourceNew, newPath)` so no `.md` is appended to assets. Tests in `tests/links.test.ts` (asset wikilink/embed/md-image, bare/path/relative, ambiguous asset names, `[[foo.v2]]` → `foo.v2.md`, moved note's relative image embed).
2. **vault.ts** — `validateMovePath()` (excluded dirs, no extension check), extension-preservation rule, lstat regular-file check, real-path containment, `listAllPaths()` for resolution vs `listNotePaths()` for scanning, clash warning by full basename for assets, unrewritten-mention warning for assets. Tests in `tests/move-links.test.ts` (png moved byte-for-byte, links rewritten, protected skipped, dry run, overwrite refused, extension change refused, symlink refused, directory refused, traversal refused, `.obsidian` refused, HTML mention warned).
3. **crud.ts** — tool title/description: "file", not "note". README tool table.
4. `npm run lint && npm test`; fresh review; PR; deploy on Mike's OK.
