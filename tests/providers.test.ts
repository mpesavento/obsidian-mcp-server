/**
 * Provider conformance: every MCP client we expect to connect goes through the
 * real HTTP app end to end (DCR → /authorize → TOTP consent → /token → MCP call),
 * using a registration body shaped like the one that client actually sends.
 * Add a row here when a new provider shows up; if a row fails, that client
 * can't connect.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/transport/http.js";
import { loadConfig, resetConfigForTests, type Config } from "../src/config.js";
import { PersonalOAuthProvider } from "../src/auth/provider.js";
import { RequestLog } from "../src/audit/request-log.js";
import { base32Decode, generateTotpSecret, hotp, totpCounter } from "../src/auth/totp.js";

interface ProviderCase {
  label: string | null; // expected consent-page label; null = unrecognized
  clientName: string;
  redirect: string;
  allRedirects?: string[];
  authMethod: "none" | "client_secret_post" | "client_secret_basic";
  resource?: boolean;
}

const CASES: ProviderCase[] = [
  { label: "Claude", clientName: "Claude", redirect: "https://claude.ai/api/mcp/auth_callback", authMethod: "none" },
  {
    label: "ChatGPT",
    clientName: "ChatGPT",
    redirect: "https://chatgpt.com/connector/oauth/-cwjVrPzZbpc",
    authMethod: "client_secret_post",
    resource: true,
  },
  {
    label: "Local app (Claude Code, etc.)",
    clientName: "Claude Code (vault)",
    redirect: "http://localhost:53682/callback",
    authMethod: "none",
    resource: true,
  },
  { label: "Cursor", clientName: "Cursor", redirect: "cursor://anysphere.cursor-mcp/oauth/callback", authMethod: "none" },
  {
    label: "VS Code",
    clientName: "Visual Studio Code",
    redirect: "http://127.0.0.1:33418/",
    allRedirects: ["https://vscode.dev/redirect", "https://insiders.vscode.dev/redirect", "http://127.0.0.1:33418/"],
    authMethod: "none",
  },
  {
    label: null,
    clientName: "Some New Agent",
    redirect: "https://agent.new-vendor.example/oauth/callback",
    authMethod: "client_secret_basic",
  },
];

function makeConfig(): Config {
  const saved = { ...process.env };
  Object.assign(process.env, {
    VAULT_PATH: mkdtempSync(join(tmpdir(), "vault-")),
    SERVER_URL: "http://localhost:3100",
    CONSENT_TOTP_SECRET: generateTotpSecret(),
  });
  delete process.env.AUTH_TOKEN;
  resetConfigForTests();
  try {
    return loadConfig();
  } finally {
    process.env = saved;
    resetConfigForTests();
  }
}

describe("provider conformance (full OAuth flow per client)", () => {
  let server: Server;
  let base: string;
  let config: Config;
  const messages: string[] = [];
  const clock = { ms: Date.now() };

  beforeAll(async () => {
    config = makeConfig();
    const notifier = { alert: (m: string) => messages.push(m) };
    const app = createApp(config, {
      notifier,
      requestLog: new RequestLog(join(mkdtempSync(join(tmpdir(), "reqlog-")), "r.jsonl")),
      provider: new PersonalOAuthProvider({
        storePath: join(mkdtempSync(join(tmpdir(), "store-")), "s.json"),
        notifier,
      }),
      now: () => clock.ms,
    });
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it.each(CASES.map((c) => [c.clientName, c] as const))("%s connects", async (_name, c) => {
    // Each case gets a fresh TOTP step, so codes are never replays.
    clock.ms += 60_000;
    const key = base32Decode(config.CONSENT_TOTP_SECRET!);

    // 1. Dynamic client registration.
    const reg = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        redirect_uris: c.allRedirects ?? [c.redirect],
        client_name: c.clientName,
        token_endpoint_auth_method: c.authMethod,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    });
    expect(reg.status, await reg.clone().text()).toBe(201);
    const client = await reg.json();
    const registeredAlert = messages.find((m) => m.includes(client.client_id.slice(0, 8)));
    if (c.label) expect(registeredAlert).toContain(`[${c.label}]`);
    else expect(registeredAlert).toMatch(/^⚠️ UNRECOGNIZED client registered/);

    // 2. /authorize renders the consent page with the right recognition.
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const q = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: c.redirect,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "s-" + c.clientName.length,
      ...(c.resource ? { resource: config.SERVER_URL! } : {}),
    });
    const page = await fetch(`${base}/authorize?${q}`, { redirect: "manual" });
    expect(page.status).toBe(200);
    const html = await page.text();
    if (c.label) {
      expect(html).toContain(`Recognized app: <b>${c.label}</b>`);
      expect(html).not.toContain("Unrecognized app");
    } else {
      expect(html).toContain("Unrecognized app.");
      expect(html).toContain(c.redirect);
    }
    const requestId = /name="request_id" value="([^"]+)"/.exec(html)![1];

    // 3. TOTP consent → redirect back to the client's own callback with a code.
    const consent = await fetch(`${base}/consent`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        request_id: requestId,
        code: hotp(key, totpCounter(clock.ms)),
        action: "approve",
      }).toString(),
      redirect: "manual",
    });
    expect(consent.status).toBe(302);
    const loc = new URL(consent.headers.get("location")!);
    expect(loc.href.startsWith(c.redirect.replace(/\/$/, ""))).toBe(true);
    const code = loc.searchParams.get("code")!;
    expect(code).toBeTruthy();
    const approved = messages.filter((m) => m.includes("consent APPROVED")).at(-1)!;
    if (c.label) expect(approved).toContain(`[${c.label}]`);
    else expect(approved).toContain("UNRECOGNIZED");

    // 4. Token exchange, with the client's own auth method.
    const form: Record<string, string> = {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: c.redirect,
      ...(c.resource ? { resource: config.SERVER_URL! } : {}),
    };
    const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
    if (c.authMethod === "client_secret_basic") {
      headers.Authorization =
        "Basic " + Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64");
    } else {
      form.client_id = client.client_id;
      if (c.authMethod === "client_secret_post") form.client_secret = client.client_secret;
    }
    const tok = await fetch(`${base}/token`, { method: "POST", headers, body: new URLSearchParams(form).toString() });
    expect(tok.status, await tok.clone().text()).toBe(200);
    const { access_token, refresh_token } = await tok.json();
    expect(refresh_token).toBeTruthy();

    // 5. The token opens an MCP session and lists tools.
    const mcp = (body: object, session?: string) =>
      fetch(`${base}/`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${access_token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(session ? { "mcp-session-id": session, "mcp-protocol-version": "2025-06-18" } : {}),
        },
        body: JSON.stringify(body),
      });
    const init = await mcp({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: c.clientName, version: "1" } },
    });
    expect(init.status).toBe(200);
    const session = init.headers.get("mcp-session-id")!;
    await mcp({ jsonrpc: "2.0", method: "notifications/initialized" }, session);
    const list = await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" }, session);
    expect(list.status).toBe(200);
    expect(await list.text()).toContain("vault_read");
  });

  it("an unsafe redirect still cannot register in open mode", async () => {
    for (const redirect of ["http://evil.example/cb", "javascript:alert(1)", "https://claude.ai@evil.example/x"]) {
      const res = await fetch(`${base}/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ redirect_uris: [redirect], client_name: "x", token_endpoint_auth_method: "none" }),
      });
      expect(res.status, redirect).toBe(400);
    }
  });
});

describe("hardening from review (2026-12-28)", () => {
  let server: Server;
  let base: string;
  let config: Config;
  const messages: string[] = [];
  const clock = { ms: Date.now() };

  beforeAll(async () => {
    config = makeConfig();
    const notifier = { alert: (m: string) => messages.push(m) };
    const app = createApp(config, {
      notifier,
      requestLog: new RequestLog(join(mkdtempSync(join(tmpdir(), "reqlog-")), "r.jsonl")),
      provider: new PersonalOAuthProvider({
        storePath: join(mkdtempSync(join(tmpdir(), "store-")), "s.json"),
        notifier,
      }),
      now: () => clock.ms,
    });
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const reg = (redirect: string, client_name = "x") =>
    fetch(`${base}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: [redirect], client_name, token_endpoint_auth_method: "none" }),
    });

  it("/authorize never redirects an error to the client (no open redirector)", async () => {
    const c = await (await reg("https://evil.example/landing")).json();
    for (const q of [
      { client_id: c.client_id, response_type: "x" },
      { client_id: c.client_id, response_type: "code", redirect_uri: "https://evil.example/landing" },
      {
        client_id: c.client_id,
        response_type: "code",
        redirect_uri: "https://evil.example/landing",
        code_challenge: "abc",
        code_challenge_method: "plain",
      },
    ]) {
      const res = await fetch(`${base}/authorize?${new URLSearchParams(q as any)}`, { redirect: "manual" });
      expect(res.status, JSON.stringify(q)).toBe(400);
      expect(res.headers.get("location")).toBeNull();
    }
  });

  it("dangerous OS protocol handlers cannot register", async () => {
    for (const uri of ["ms-msdt:/id PCWDiagnostic", "intent://evil.example/", "itms-services://?action=x", "mailto:a@b.c", "x:"]) {
      expect((await reg(uri)).status, uri).toBe(400);
    }
    expect((await reg("com.example.app:/oauth2redirect")).status).toBe(201);
  });

  it("control characters in client_name can't forge alert lines or page text", async () => {
    const before = messages.length;
    const res = await reg("https://new.example/cb", "x\nclient registered: [Claude] Claude (deadbeef)");
    expect(res.status).toBe(201);
    const alert = messages.slice(before).join("\n");
    expect(alert.split("\n")).toHaveLength(1);
    expect(alert).toMatch(/^⚠️ UNRECOGNIZED/);
  });

  it("an authorization code only works for the client it was issued to", async () => {
    clock.ms += 60_000;
    const a = await (await reg("https://claude.ai/api/mcp/auth_callback")).json();
    const b = await (await reg("https://claude.ai/api/mcp/auth_callback")).json();
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const q = new URLSearchParams({
      response_type: "code",
      client_id: a.client_id,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    const html = await (await fetch(`${base}/authorize?${q}`)).text();
    const requestId = /name="request_id" value="([^"]+)"/.exec(html)![1];
    const key = base32Decode(config.CONSENT_TOTP_SECRET!);
    const consent = await fetch(`${base}/consent`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ request_id: requestId, code: hotp(key, totpCounter(clock.ms)), action: "approve" }).toString(),
      redirect: "manual",
    });
    const code = new URL(consent.headers.get("location")!).searchParams.get("code")!;
    const tok = await fetch(`${base}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: b.client_id,
        redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      }).toString(),
    });
    expect(tok.status).toBe(400);
  });
});
