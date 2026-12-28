# Deployment Guide

## Table of Contents

- [Local Setup (Claude Desktop & Code)](#local-setup)
- [Raspberry Pi + Tailscale Funnel](#raspberry-pi--tailscale-funnel)
- [Google Cloud Run](#google-cloud-run)
- [Security Considerations](#security-considerations)
- [Connecting Claude.ai](#connecting-claudeai)

---

## Local Setup

### Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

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

Restart Claude Desktop after saving. The server runs as a subprocess — no port needed.

### Claude Code (local)

```bash
claude mcp add obsidian-vault \
  -e VAULT_PATH=/path/to/your/vault \
  -- node /path/to/obsidian-mcp-server/dist/index.js
```

Verify:
```bash
claude mcp list
```

---

## Raspberry Pi + Tailscale Funnel

### Prerequisites

- Raspberry Pi running **64-bit OS** (verify: `uname -m` → `aarch64`)
- Tailscale installed and running (`tailscale status` shows connected)
- Obsidian vault synced to Pi (via Obsidian Sync, rsync, or Git)
- Node.js 22+ installed (recommend 24 LTS via [nvm](https://github.com/nvm-sh/nvm))

### Step 1: Install the server on the Pi

```bash
# Clone and build
git clone https://github.com/mpesavento/obsidian-mcp-server.git
cd obsidian-mcp-server
npm install
npm run build

# Configure
cp .env.example .env
```

Edit `.env`:
```bash
VAULT_PATH=/home/pi/vault
AUTH_TOKEN=<generate with: openssl rand -hex 32>
PORT=3100
AGENT_NAME_DEFAULT=claude
SERVER_URL=https://YOUR-PI-HOSTNAME.tail12345.ts.net
```

Replace `YOUR-PI-HOSTNAME.tail12345.ts.net` with your actual Tailscale hostname (find it with `tailscale status`).

### Step 2: Test locally on the Pi

```bash
node dist/index.js --transport http

# In another terminal:
curl http://localhost:3100/health
# → {"status":"ok","version":"0.1.0","transport":"http",...}
```

### Step 3: Enable Tailscale Funnel

Tailscale Funnel exposes a local port to the public internet with automatic TLS.

**One-time setup in Tailscale admin console** (https://login.tailscale.com/admin):

1. Enable **MagicDNS** (Settings → DNS)
2. Enable **HTTPS Certificates** (Settings → DNS → HTTPS Certificates)
3. Enable **Funnel** in ACL policy (Access Controls → Edit):
   ```json
   {
     "nodeAttrs": [
       {
         "target": ["autogroup:member"],
         "attr": ["funnel"]
       }
     ]
   }
   ```

**Start the funnel:**
```bash
sudo tailscale funnel --bg 3100
```

Verify:
```bash
sudo tailscale funnel status
# Should show:
# https://YOUR-PI-HOSTNAME.tail12345.ts.net (Funnel on)
# |-- / proxy http://127.0.0.1:3100

# Test from outside your network:
curl https://YOUR-PI-HOSTNAME.tail12345.ts.net/health
```

### Step 4: Create a systemd service

You have two options: **user-level** (recommended for personal use) or **system-level**.

> **Pick one — don't install both.** If both A and B are enabled they will fight over port 3100. Whichever loses the race exits cleanly, restarts in 5s, and burns CPU forever in a silent restart loop. (Ask me how I know.)

#### Option A: User-level service (recommended)

User-level services are easier to manage, don't require sudo, and run with your normal file permissions.

```bash
mkdir -p ~/.config/systemd/user

cat > ~/.config/systemd/user/obsidian-mcp-server.service << 'EOF'
[Unit]
Description=Obsidian MCP Server
After=network.target

[Service]
Type=simple
WorkingDirectory=/home/YOUR_USER/obsidian-mcp-server
ExecStart=/usr/bin/node dist/index.js --transport http
Restart=always
RestartSec=5

# The .env file in WorkingDirectory is loaded automatically by dotenv
# Add any additional environment variables here:
Environment=QMD_COLLECTION=exobrain
# Required if you use QMD: systemd's default PATH excludes ~/.local/bin and
# ~/.npm-global/bin, so spawn("qmd") would ENOENT even though qmd is installed.
# Either set PATH explicitly here, or set QMD_BIN to the absolute path of qmd.
Environment="PATH=%h/.local/bin:%h/.npm-global/bin:/usr/local/bin:/usr/bin:/bin"
# Alternative: Environment=QMD_BIN=/home/YOUR_USER/.local/bin/qmd

[Install]
WantedBy=default.target
EOF

# Enable linger so the service starts at boot (without requiring login)
loginctl enable-linger $USER

# Start the service
systemctl --user daemon-reload
systemctl --user enable obsidian-mcp-server
systemctl --user start obsidian-mcp-server

# Check status
systemctl --user status obsidian-mcp-server
journalctl --user -u obsidian-mcp-server -f   # follow logs
```

**Managing the service:**
```bash
systemctl --user start obsidian-mcp-server
systemctl --user stop obsidian-mcp-server
systemctl --user restart obsidian-mcp-server
systemctl --user status obsidian-mcp-server
```

#### Option B: System-level service

Use this for multi-user servers or when you want stricter isolation.

```bash
sudo tee /etc/systemd/system/obsidian-mcp.service > /dev/null << 'EOF'
[Unit]
Description=Obsidian MCP Server
After=network.target tailscaled.service

[Service]
Type=simple
User=pi
WorkingDirectory=/home/pi/obsidian-mcp-server
EnvironmentFile=/home/pi/obsidian-mcp-server/.env
ExecStart=/usr/bin/node dist/index.js --transport http
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal
# Required if you use QMD — see Option A above for the rationale.
# Either set PATH explicitly:
Environment="PATH=/home/pi/.local/bin:/home/pi/.npm-global/bin:/usr/local/bin:/usr/bin:/bin"
# Or set QMD_BIN to an absolute path:
# Environment=QMD_BIN=/home/pi/.local/bin/qmd

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable obsidian-mcp
sudo systemctl start obsidian-mcp

# Check status
sudo systemctl status obsidian-mcp
sudo journalctl -u obsidian-mcp -f   # follow logs
```

> **Note:** If Node.js was installed via nvm, update `ExecStart` to use the full path:
> `ExecStart=/home/pi/.nvm/versions/node/v24.x.x/bin/node dist/index.js --transport http`

#### Troubleshooting: Port already in use

If the service fails to start, check for orphan processes on port 3100:

```bash
lsof -i :3100
# Kill any orphan process
kill <PID>
# Then restart
systemctl --user restart obsidian-mcp-server
```

#### Troubleshooting: `vault_search_status` reports `QMD is not installed`

If `qmd --help` works fine in your shell but the MCP server insists QMD is not installed, the cause is almost always systemd's default `PATH`. systemd does not inherit your shell's PATH — it uses a minimal one that excludes `~/.local/bin` and `~/.npm-global/bin`, where most QMD installs land.

Two fixes (either works):

```ini
# Option 1: set PATH so spawn("qmd") resolves
Environment="PATH=%h/.local/bin:%h/.npm-global/bin:/usr/local/bin:/usr/bin:/bin"

# Option 2: skip PATH entirely; point at the binary directly
Environment=QMD_BIN=/home/YOUR_USER/.local/bin/qmd
```

Add either to your unit file, then `systemctl --user daemon-reload && systemctl --user restart obsidian-mcp-server`. To find where QMD lives: `which qmd`.

#### Troubleshooting: silent restart loop (service appears to start, then exits cleanly)

Symptoms: `journalctl` shows `Server started on HTTP transport`, then `Deactivated successfully` within 1s, then a restart 5s later — repeating forever. Restart counter climbs into the thousands.

Cause: another process is already bound to port 3100 — usually a duplicate service (e.g. you installed both Option A and Option B). The new instance's `app.listen` succeeds at the syscall level (Linux can permit duplicate binds in some cases), but the OS will not deliver connections to it, so the process settles into a state where its event loop has no work and Node exits cleanly.

Fix: pick one service, disable the other.
```bash
# See what's holding the port:
sudo ss -tlnp 'sport = :3100'
# Disable whichever duplicate you don't want:
sudo systemctl disable --now obsidian-mcp.service       # if you're keeping user-level
systemctl --user disable --now obsidian-mcp-server      # if you're keeping system-level
```

### Step 5: Set up QMD semantic search (optional)

The server includes semantic search tools (`vault_semantic_search`, `vault_vector_search`, `vault_hybrid_search`) powered by [QMD](https://github.com/tobi/qmd). These require QMD to be installed and the vault to be indexed.

#### Install QMD

```bash
npm install -g @tobilu/qmd
```

#### Index the vault

```bash
# Create the collection (one-time)
qmd collection add /path/to/your/vault --name exobrain --mask "**/*.md"

# Verify
qmd collection list
```

#### Generate embeddings (optional, enables vector search)

BM25 keyword search works immediately. For semantic similarity search, generate embeddings:

```bash
qmd embed
```

> **Note:** This is CPU-intensive and takes ~50 minutes on a Raspberry Pi 5 (1031 chunks). Run it once; subsequent updates are incremental.

#### Configure the MCP server

Set the collection name via environment variable:

```bash
# In .env or systemd service
QMD_COLLECTION=exobrain
```

#### Verify search tools

```bash
curl -s http://localhost:3100/health  # server running

# Test via MCP (requires auth)
curl -X POST https://your-url/ \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"vault_search_status","arguments":{}},"id":1}'
```

The `vault_search_status` tool shows:
- Whether QMD is available
- Number of files indexed
- Whether embeddings are available

### Step 6: Connect Claude Code remotely

```bash
claude mcp add obsidian-vault \
  --transport http \
  https://YOUR-PI-HOSTNAME.tail12345.ts.net/ \
  --header "Authorization: Bearer YOUR_AUTH_TOKEN"
```

---

## Google Cloud Run

Cloud Run is a good alternative or fallback if the Pi is unreliable. The server is stateless (vault is the only persistent state, backed by Git), and Cloud Run provides automatic HTTPS, scaling, and ~$0/month for personal use.

### How it works

1. Docker image includes the MCP server
2. On container startup, the vault is cloned from your private GitHub repo
3. Server runs in HTTP mode with OAuth + bearer auth
4. Vault writes are periodically pushed back to Git

### Prerequisites

- Google Cloud project with billing enabled
- `gcloud` CLI installed and authenticated
- Private GitHub repo with your vault (as a Git backup)
- GitHub fine-grained PAT with `contents: read+write` on the vault repo

### Step 1: Create deployment files

The repo includes:
- `Dockerfile` — multi-stage build
- `.dockerignore` — excludes dev files
- `docker-entrypoint.sh` — clones vault at startup

### Step 2: Create secrets

```bash
# Enable required APIs
gcloud services enable \
  run.googleapis.com \
  secretmanager.googleapis.com \
  artifactregistry.googleapis.com \
  cloudbuild.googleapis.com

# Generate and store auth token
AUTH_TOKEN=$(openssl rand -hex 32)
echo "AUTH_TOKEN: $AUTH_TOKEN"  # save this for Claude Code

echo -n "$AUTH_TOKEN" | gcloud secrets create AUTH_TOKEN --data-file=-
echo -n "ghp_YOUR_GITHUB_PAT" | gcloud secrets create GITHUB_TOKEN --data-file=-

# Grant Cloud Run service account access
PROJECT_NUMBER=$(gcloud projects describe $(gcloud config get-value project) \
  --format='value(projectNumber)')

for SECRET in AUTH_TOKEN GITHUB_TOKEN; do
  gcloud secrets add-iam-policy-binding $SECRET \
    --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" \
    --role="roles/secretmanager.secretAccessor"
done
```

### Step 3: Deploy

```bash
cd /path/to/obsidian-mcp-server

# Deploy from source (Cloud Build handles the Docker build)
gcloud run deploy obsidian-mcp \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --memory 512Mi \
  --cpu 1 \
  --timeout 3600 \
  --cpu-boost \
  --max-instances 2 \
  --set-env-vars "VAULT_PATH=/vault,AGENT_NAME_DEFAULT=claude,VAULT_REPO=https://github.com/YOUR_USER/YOUR_VAULT_REPO.git" \
  --update-secrets "AUTH_TOKEN=AUTH_TOKEN:latest,GITHUB_TOKEN=GITHUB_TOKEN:latest"
```

> **Why `--allow-unauthenticated`?** The server handles its own auth via OAuth 2.1 and bearer tokens. Cloud Run's IAM auth would block Claude.ai from reaching the OAuth endpoints.

### Step 4: Set SERVER_URL

After deploy, Cloud Run outputs the service URL. Set it so OAuth metadata endpoints return the correct issuer:

```bash
SERVICE_URL=$(gcloud run services describe obsidian-mcp \
  --region us-central1 \
  --format='value(status.url)')

echo "Service URL: $SERVICE_URL"

gcloud run services update obsidian-mcp \
  --region us-central1 \
  --update-env-vars "SERVER_URL=$SERVICE_URL"
```

### Step 5: Verify

```bash
# Health check
curl "$SERVICE_URL/health"

# OAuth metadata
curl "$SERVICE_URL/.well-known/oauth-authorization-server" | python3 -m json.tool

# HEAD check (protocol version)
curl -I "$SERVICE_URL"
# Should include: MCP-Protocol-Version: 2025-06-18

# Test with Claude Code
claude mcp add obsidian-vault \
  --transport http \
  "$SERVICE_URL" \
  --header "Authorization: Bearer $AUTH_TOKEN"
```

### Cost

| Scenario | Estimated cost |
|----------|---------------|
| No `--min-instances` (cold starts OK) | **$0/month** (within free tier) |
| `--min-instances=1` (no cold starts) | **~$2-3/month** |

Based on ~10 requests/day. Cloud Run free tier includes 180K vCPU-seconds, 360K GiB-seconds, and 2M requests per month.

### Vault sync for writes

Writes modify the local Git clone inside the container. The entrypoint script includes a background sync loop that commits and pushes changes every 5 minutes:

```
write → local filesystem → git commit/push (every 5 min) → GitHub → Pi (via git pull or Obsidian Sync)
```

If the container is terminated between syncs, recent writes may be lost. For personal use with infrequent writes, this is acceptable. Set `--min-instances=1` to reduce the risk.

### Updating the deployment

```bash
# After code changes
gcloud run deploy obsidian-mcp \
  --source . \
  --region us-central1
```

---

## Security Considerations

### Authentication model

The server supports two auth mechanisms:

1. **OAuth 2.1 with DCR** — Required by Claude.ai. The server acts as both authorization server and resource server. Client registration, auth code exchange, and token refresh are handled automatically.

2. **Static bearer token** — For Claude Code remote access. Set via `AUTH_TOKEN` env var. Simpler, no browser redirect needed.

Both are accepted by the `DualTokenVerifier` — an incoming request with a valid OAuth token or a matching static bearer token is authenticated.

### Tailscale Funnel: understanding the exposure

Tailscale Funnel makes the server reachable at a public HTTPS URL (`https://your-hostname.ts.net`). This means:

**What's protected:**
- All MCP endpoints (`POST /`, `GET /`, `DELETE /`) require a valid bearer token
- TLS is handled by Tailscale — traffic is encrypted end-to-end
- The `.ts.net` hostname is not easily guessable (includes your tailnet name)

**What's exposed:**
- `GET /health` — returns server status (no vault data)
- `/.well-known/oauth-authorization-server` — OAuth metadata (public by design)
- `/.well-known/oauth-protected-resource` — resource metadata (public by design)
- `GET /authorize` — the OAuth authorization endpoint

### Consent gate (TOTP), provider-agnostic registration, logging

Since 2026-11 the server no longer auto-approves. **The HTTP transport refuses to start without `CONSENT_TOTP_SECRET`.**

- **`/authorize`** shows a consent page. A code is issued only after the current 6-digit TOTP code from the owner's authenticator app is entered.
  - Protections: one-time use per 30 s step (no replay), 5 attempts per request, and a 15-minute lockout after 10 failures.
  - You do this once per client connection. Refresh tokens keep it connected afterwards.
- **`/register`** (`OAUTH_REGISTRATION_MODE=open`, the default) accepts any safe redirect: `https`, loopback `http` (`OAUTH_ALLOW_LOOPBACK`), or a native-app scheme. Clients are labelled by provider (Claude, ChatGPT, local apps, Cursor, VS Code; add more with `OAUTH_KNOWN_PROVIDERS="Name=prefix|prefix;Other=prefix"`). Unknown clients get an "Unrecognized app" warning on the consent page and a ⚠️ alert. `OAUTH_REGISTRATION_MODE=allowlist` accepts only `OAUTH_ALLOWED_REDIRECT_URIS` plus loopback. At most `OAUTH_MAX_CLIENTS` clients are kept, and the oldest are evicted first.
- **`/token`** accepts `none`, `client_secret_post` and `client_secret_basic`.
- **CORS** allows only `CORS_ALLOWED_ORIGINS` and never reflects the Origin.
- **Request log:** one JSON line per request (`REQUEST_LOG_PATH`) with time, method, path, status, client IP, user agent, client_id, and the JSON-RPC method, tool names and write flag. Tokens, codes and request bodies are never logged.
- **Alerts** (`ALERT_TELEGRAM_BOT_TOKEN` + `ALERT_TELEGRAM_CHAT_ID`, otherwise stderr) fire on:
  - every client registration, and every rejected one
  - consent approvals, failed codes and lockouts
  - 20 or more 401s from one IP within 10 minutes

Setup: `npm run build && node scripts/totp-setup.mjs qr.png`. Scan the QR into your authenticator, put the secret in `.env`, then delete `qr.png`. `node scripts/totp-setup.mjs --check` prints the current code.

### Cloud Run security

- **`--allow-unauthenticated`** is required because Claude.ai must reach the OAuth endpoints without Google IAM credentials. The server's own auth layer handles access control.
- Secrets are stored in Google Secret Manager, not in env vars or code.
- The container runs as a non-root user (`USER node` in Dockerfile).
- The vault is cloned via a scoped GitHub PAT (single-repo, read+write only).

### Recommendations by deployment scenario

| Scenario | Auth | Additional hardening |
|----------|------|---------------------|
| Local only (Desktop/Code) | None needed (stdio) | — |
| Pi + Claude Code remote | Bearer token | Restrict Tailscale ACLs |
| Pi/Mac mini + Claude.ai | OAuth + TOTP consent gate | Request log + Telegram alerts |
| Cloud Run + Claude.ai | OAuth + TOTP consent gate | Same |
| Cloud Run + Claude Code | Bearer token | Token in Secret Manager |

---

## Connecting Claude.ai

Claude.ai accesses remote MCP servers via **Connectors** (Settings → Connectors or Integrations).

### Via Tailscale Funnel (Pi)

1. Go to [claude.ai](https://claude.ai) → Settings → Integrations (or Connectors)
2. Click **Add Custom Integration**
3. Enter the URL: `https://YOUR-PI-HOSTNAME.tail12345.ts.net/`
4. Claude.ai will:
   - Discover the OAuth metadata at `/.well-known/oauth-authorization-server`
   - Register itself as a client via `/register`
   - Open a browser tab to `/authorize`. Enter the current authenticator code and click Allow.
   - Exchange the auth code for a token at `/token`
5. Once connected, the vault tools appear in Claude.ai's tool list

### Via Cloud Run

Same steps, but use the Cloud Run URL:
`https://obsidian-mcp-HASH-us-central1.a.run.app/`

### Troubleshooting

**"Connection failed" or timeout:**
- Verify the server is running: `curl https://your-url/health`
- Check OAuth metadata: `curl https://your-url/.well-known/oauth-authorization-server`
- Verify HEAD endpoint: `curl -I https://your-url/` (should include `MCP-Protocol-Version` header)

**"Invalid session" errors:**
- The server uses stateful sessions. If the server restarted, existing sessions are lost.
- Claude.ai should automatically re-initialize. If not, remove and re-add the integration.

**OAuth re-auth after server restart:**
- OAuth tokens are stored in memory. A server restart invalidates all tokens.
- Claude.ai will automatically re-authenticate via the refresh token or a new auth flow.
- Refresh tokens are persisted, so a restart usually needs no action. A brand-new auth flow asks for the TOTP code again.
