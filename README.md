# obsidian-mcp-server

MCP server providing read/write access to an Obsidian vault. Supports both local (stdio) and remote (HTTP) transports with OAuth 2.1 and bearer token authentication.

## Tools

### CRUD Operations
| Tool | Description |
|------|-------------|
| `vault_read` | Read a note's content + parsed YAML frontmatter |
| `vault_write` | Create or overwrite a note (auto-manages timestamps and attribution in frontmatter; keeps an existing note's frontmatter if you pass none) |
| `vault_append` | Append content to a note with separator (ideal for log entries) |
| `vault_delete` | Soft-delete to `.trash/` |
| `vault_move` | Move or rename any file (note or attachment), rewriting links to it in notes ([details](#moving-notes-and-links)) |

### Search & Discovery
| Tool | Description |
|------|-------------|
| `vault_search` | Full-text search (ripgrep with Node.js fallback) |
| `vault_list` | List files/folders in a directory |
| `vault_recent` | Recently modified notes |
| `vault_frontmatter` | Read or atomically update frontmatter fields |
| `vault_info` | Vault stats and folder structure |

### Semantic Search (QMD)
| Tool | Description |
|------|-------------|
| `vault_semantic_search` | BM25 keyword search — fast, local, always available |
| `vault_vector_search` | Embedding-based similarity search (requires `qmd embed`) |
| `vault_hybrid_search` | BM25 + query expansion + LLM reranking |
| `vault_search_status` | Check QMD index status and embedding availability |
| `vault_search_update` | Update the QMD index after vault changes |

> **Note:** Semantic search tools require [QMD](https://github.com/tobi/qmd) to be installed (`npm i -g @tobilu/qmd`) and the vault indexed (`qmd collection add /path/to/vault --name vault`). See [docs/deployment.md](docs/deployment.md) for setup.

### Moving notes and links

`vault_move` moves any regular file in the vault: notes and attachments (images, SVGs, PDFs, other binaries).
The file is renamed in place, so its bytes are never read or changed. A path without an extension means a note
(`.md`); the extension cannot change (`a.png` to `b.png` is fine, `a.png` to `a.jpg` is refused with
`INVALID_EXTENSION`). Directories and symlinks are refused (`NOT_A_FILE`), as is any destination whose real path
leaves the vault (`PATH_TRAVERSAL`) and any hidden or excluded file or folder, in any letter case (`EXCLUDED_DIR`).
The move never replaces a file that appears at the destination mid-move (hard link, then unlink). Reading and editing stay `.md`-only.

It keeps the vault's links valid. Unless you pass `update_links: false`, it rewrites links in
notes that point at the moved file:

- wikilinks and embeds: `[[note]]`, `[[folder/note]]`, `[[../note]]`, `![[note]]`, with `#heading`, `#^block`,
  `|alias` and the escaped pipe used in tables (`\|`) preserved
- markdown links to notes: `[text](folder/note.md#heading)`, including Obsidian's bare shortest-path form `[text](note.md)`
- the same forms for attachments: `![[logo.png]]`, `![[logo.png|200]]`, `[[spec.pdf]]`, `![alt](../assets/logo.png)`.
  A link with a non-md extension means that exact file (falling back to a note, so `[[v1.2]]` still finds `v1.2.md`)
- links inside code blocks and inline code are left alone

A bare `[[name]]` keeps working after a folder-only move and is renamed when the file name changes. Where a bare
name would become ambiguous it is rewritten as a vault-root path.

Edits are made on the raw text, so the frontmatter of rewritten notes is not re-serialized (bare dates stay bare)
and their `modified` / `last_modified_by` are not touched.

Not rewritten, but reported in the result:
- notes matching `MOVE_PROTECTED_PATHS` or `LINK_REWRITE_SKIP` are listed under `protected_skipped`
- links whose bare name is shared by several files are listed under `ambiguous`
- notes that mention a moved attachment's file name outside a recognized link (HTML `src`, a plain frontmatter
  value) are listed in `warnings`

`vault_move` never overwrites an existing file (`ALREADY_EXISTS`), and `dry_run: true` returns the plan without
changing anything. Resolution is case-insensitive, like Obsidian's. Not handled: links to headings that were
renamed, markdown links whose path contains spaces or `<>`, and links written in HTML.

## Quick Start

```bash
npm install
npm run build
```

### Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "obsidian-vault": {
      "command": "node",
      "args": ["/path/to/obsidian-mcp-server/dist/index.js"],
      "env": {
        "VAULT_PATH": "/path/to/your/vault"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add obsidian-vault \
  -e VAULT_PATH=/path/to/your/vault \
  -- node /path/to/obsidian-mcp-server/dist/index.js
```

### Remote (HTTP mode)

```bash
# Create .env from template
cp .env.example .env
# Edit .env: set VAULT_PATH, AUTH_TOKEN, SERVER_URL

# Start in HTTP mode
node dist/index.js --transport http
```

Connect Claude Code remotely:
```bash
claude mcp add obsidian-vault \
  --transport http \
  https://your-server-url/ \
  --header "Authorization: Bearer YOUR_TOKEN"
```

## Configuration

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `VAULT_PATH` | Yes | — | Absolute path to Obsidian vault root |
| `AUTH_TOKEN` | No | — | Static bearer token for Claude Code remote access |
| `PORT` | No | `3100` | HTTP server port |
| `AGENT_NAME_DEFAULT` | No | `claude` | Default agent name for frontmatter attribution |
| `SERVER_URL` | No | `http://localhost:PORT` | Public URL (for OAuth metadata endpoints) |
| `MOVE_PROTECTED_PATHS` | No | (empty) | Comma-separated, vault-relative globs (`*`, `**`, case-insensitive). `vault_move` refuses to move a file into or out of a matching path (`PROTECTED_PATH`) and never rewrites links inside matching notes. Use it for folders an agent must not reorganize (e.g. `private/**,journal/**,**/decisions.md`) |
| `LINK_REWRITE_SKIP` | No | (empty) | Same glob syntax. `vault_move` never rewrites links inside matching notes (reported under `protected_skipped`), but files there can still be moved |
| `QMD_COLLECTION` | No | `vault` | Name of the QMD collection the vault is indexed under (`qmd collection add <vault> --name <name>`) |
| `SEARCH_ZONES` | No | (empty) | Optional named folders for `vault_search`'s `zone` filter, `name=folder,name=folder` (e.g. `daily=journal/daily,projects=work/projects`). The generic `folder` filter always works; with no zones the `zone` parameter is not offered |

## Deployment

See [docs/deployment.md](docs/deployment.md) for detailed instructions on:
- Raspberry Pi + Tailscale Funnel
- Google Cloud Run
- Security considerations

## Development

```bash
npm run dev          # Watch mode (recompile on changes)
npm test             # Run tests
npm run lint         # Type-check without emitting
```

## Architecture

```
src/
├── index.ts              # Entry point (--transport stdio|http)
├── server.ts             # McpServer factory + tool registration
├── config.ts             # Environment config with Zod validation
├── vault.ts              # Filesystem ops, path validation, atomic writes, frontmatter
├── links.ts              # Link parsing, resolution and rewriting for vault_move (pure functions)
├── auth/
│   ├── provider.ts       # OAuth 2.1 server (TOTP consent gate, open DCR)
│   ├── clients.ts        # redirect policy + known-provider labels
│   └── bearer.ts         # Dual token verifier (OAuth + static bearer)
├── transport/
│   ├── stdio.ts          # Stdio transport (Claude Desktop / Code local)
│   └── http.ts           # Express + Streamable HTTP + OAuth routes
├── search/
│   ├── ripgrep.ts        # rg subprocess search
│   └── native.ts         # Node.js fallback (glob + regex)
└── tools/
    ├── crud.ts           # vault_read/write/append/delete/move
    ├── search.ts         # vault_search/list/recent
    └── metadata.ts       # vault_frontmatter/info
```

## Security

The HTTP transport is meant to be reachable from the public internet, and it requires a TOTP consent gate to start. See [SECURITY.md](SECURITY.md) for the threat model, controls and rotation procedure.

## License

MIT. See [LICENSE](LICENSE).
