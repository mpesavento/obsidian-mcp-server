# Provider-agnostic registration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Any MCP client can register; TOTP consent stays the gate; known providers are labelled, unknown ones warned.
**Architecture:** New `src/auth/clients.ts` (redirect policy + provider registry), consumed by `PersonalOAuthProvider.registerClient` and `ConsentGate.render`/`handle`. Mode + extra providers via env in `src/config.ts`, wired in `src/transport/http.ts`.
**Tech Stack:** TypeScript, express, @modelcontextprotocol/sdk, vitest.
**Spec:** docs/superpowers/specs/2026-12-28-provider-agnostic-registration-design.md

## Global Constraints
- `OAUTH_REGISTRATION_MODE` default `open`; `allowlist` = previous behaviour exactly.
- No token without a valid TOTP code, in either mode.
- Unknown-client alert text starts with `⚠️ UNRECOGNIZED`.

## Review Focus
- A client registering several redirects from different providers → treated as unrecognized (test in Task 1).
- Uppercase / trailing-slash variants of known callbacks (`https://ChatGPT.com/connector/oauth/x`) → URL-normalised host match (Task 1).
- `https://chatgpt.com.evil.example/connector/oauth/x` lookalike → unrecognized, not ChatGPT (Task 1).
- Redirect with userinfo `https://claude.ai@evil.example/...` → rejected (Task 1).
- Persisted clients registered before this change still load and work (no store migration needed; Task 3 runs existing store tests).

---

### Task 1: redirect policy + provider registry
**Files:** Create `src/auth/clients.ts`; Test `tests/clients.test.ts`
**Produces:**
- `isAcceptableRedirect(uri: string): boolean`
- `interface KnownProvider { name: string; match: (u: URL) => boolean }`
- `KNOWN_PROVIDERS: KnownProvider[]`
- `parseKnownProviders(spec: string): KnownProvider[]` (`Name=prefix|prefix;Name2=prefix`, prefix match on the full href)
- `identifyProvider(uris: string[], providers?: KnownProvider[]): string | null`
- [ ] tests: accepts chatgpt/claude/loopback/cursor/vscode/arbitrary https; rejects javascript:, data:, file:, http://evil, userinfo, fragment, garbage; identifies each provider; lookalike host → null; mixed providers → null; env-parsed provider matches.
- [ ] implement, run `npx vitest run tests/clients.test.ts` → PASS, commit.

### Task 2: provider registration modes + alerts
**Files:** Modify `src/auth/provider.ts`, `src/config.ts`, `src/transport/http.ts`; Test `tests/auth.test.ts`
**Consumes:** Task 1. **Produces:** option `registrationMode?: "open" | "allowlist"` (default `"open"`), `knownProviders?: KnownProvider[]`; `providerLabel(client): string | null` public method.
- [ ] tests: open mode accepts `https://chatgpt.com/connector/oauth/abc` with alert containing `[ChatGPT]`; open mode accepts `https://new-app.example/cb` with alert starting `⚠️ UNRECOGNIZED`; open mode rejects `javascript:alert(1)`; allowlist mode rejects chatgpt (old test kept under allowlist).
- [ ] config: `OAUTH_REGISTRATION_MODE` enum default open; `OAUTH_KNOWN_PROVIDERS` string default "". Wire in http.ts.
- [ ] run full suite, commit.

### Task 3: consent page labelling + conformance suite
**Files:** Modify `src/auth/consent.ts` (gate gets `labelFor(client) => string|null`); Test `tests/http.test.ts`, Create `tests/providers.test.ts`
- [ ] consent page: known → `Recognized app: <name>`; unknown → warning block containing `Unrecognized app` and the full redirect URI. Approval alert includes `[<name>]` or `UNRECOGNIZED`.
- [ ] providers.test.ts: table of {Claude, ChatGPT, Claude Code, Cursor, VS Code, Unknown} with realistic DCR bodies; each: register 201 → /authorize shows page with expected label → TOTP approve → 302 to its redirect with code → /token → `tools/list` 200 with bearer. Custom-scheme redirects asserted from Location header only.
- [ ] http.test.ts: foreign-redirect test now expects 201 in open mode and 400 in allowlist mode.
- [ ] `npm test` and `npm run build` green, commit.
