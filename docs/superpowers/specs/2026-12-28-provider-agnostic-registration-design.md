# Provider-agnostic client registration (design)

Date: 2026-12-28. Approved approach: C (Mike, 2026-12-28 via Telegram).

## Why
ChatGPT could not connect: `/register` rejected its callback
`https://chatgpt.com/connector/oauth/<per-connector-id>` because the
registration allowlist only knew the two Claude callbacks plus loopback.
A per-provider exact allowlist cannot scale (ChatGPT's callback is per
connector) and breaks again for every new MCP client. The TOTP consent gate
already prevents any token being issued without Mike, so it should be the
gate; the redirect check should stop being a wall and become a signal.

## Goals
- Any standards-following MCP client (Claude web/mobile/Desktop, Claude Code,
  ChatGPT, Cursor, VS Code, future ones) can register and connect with no
  code or config change.
- Nothing gets a token without a valid TOTP code (unchanged).
- Mike can tell at the consent page whether the app is one he recognises.
- A conformance test suite that runs the full flow (register → authorize →
  TOTP consent → token → MCP call) for each known provider's real
  registration shape, so regressions show up for all providers at once.

## Non-goals / out of scope
- Upstream identity login (Google/GitHub OAuth) or a hosted IdP.
- Read-only/scoped split (decided against 2026-11-23).

## Approaches considered
- A. Provider registry as an allowlist (patterns per provider). Tight, but
  every new client needs a config change and restart.
- B. Open registration, TOTP as the only gate. Scales, but gives no signal
  that an app is unfamiliar.
- **C (chosen). Open registration + known-provider registry used only for
  labelling.** Scales like B; unknown apps get a warning on the consent page
  and a louder alert.

## Design
1. `src/auth/clients.ts`: redirect-URI policy + known-provider registry.
   - `isAcceptableRedirect(uri)`: allow `https:` (no userinfo, no fragment);
     `http:` only for loopback hosts (RFC 8252); private-use custom schemes
     containing a dot or of form `name://` used by native apps (e.g.
     `cursor://`, `vscode://`) per RFC 8252 §7.1. Reject `javascript:`,
     `data:`, `file:`, `vbscript:`, `blob:`, non-loopback `http:`, unparsable.
   - `KNOWN_PROVIDERS`: ordered list `{ name, match(uri) }` for Claude
     (claude.ai/claude.com `/api/mcp/auth_callback`), ChatGPT
     (`https://chatgpt.com/connector/oauth/*`,
     `https://chatgpt.com/connector_platform_oauth_redirect`), Claude Code /
     local clients (loopback), Cursor (`cursor://`), VS Code
     (`vscode://`, `https://vscode.dev/redirect`, `https://insiders.vscode.dev/redirect`).
   - `identifyProvider(uris)` returns the provider name only when every
     registered redirect matches the same provider; otherwise `null`.
   - Extra known providers via env `OAUTH_KNOWN_PROVIDERS`
     (`Name=prefix|prefix;Name2=prefix`), prefix match.
2. Registration mode via env `OAUTH_REGISTRATION_MODE=open|allowlist`,
   default `open`. `allowlist` keeps today's behaviour
   (`OAUTH_ALLOWED_REDIRECT_URIS` + loopback) as an escape hatch.
3. Alerts: known provider → `client registered: <name> [ChatGPT] …`;
   unknown → `⚠️ UNRECOGNIZED client registered: …`. Rejections unchanged.
4. Consent page: shows "Recognized: <provider>" for known; for unknown, a
   prominent warning: "Unrecognized app. Only approve if you just started
   this connection yourself." plus the full redirect URI (not just origin).
   Approval alert includes the provider label or UNRECOGNIZED.
5. Tests:
   - unit tests for `isAcceptableRedirect` and `identifyProvider`.
   - `tests/providers.test.ts`: table-driven conformance, one row per known
     provider with a realistic DCR body, plus one unknown https client,
     each run through the real HTTP app end to end and finishing with an
     authenticated `tools/list`.
   - existing tests updated where they asserted rejection of foreign https
     callbacks (now: accepted in open mode, rejected in allowlist mode).

## Left to the builder
Exact consent page wording/styling; alert wording.
