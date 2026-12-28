import { describe, it, expect } from "vitest";
import {
  isAcceptableRedirect,
  identifyProvider,
  parseKnownProviders,
  KNOWN_PROVIDERS,
} from "../src/auth/clients.js";

describe("isAcceptableRedirect", () => {
  it.each([
    "https://claude.ai/api/mcp/auth_callback",
    "https://chatgpt.com/connector/oauth/-cwjVrPzZbpc",
    "http://localhost:33418/callback",
    "http://127.0.0.1:5000/cb",
    "http://[::1]:8080/cb",
    "cursor://anysphere.cursor-mcp/oauth/callback",
    "vscode://vscode.github-authentication/did-authenticate",
    "https://some-new-client.example/oauth/cb",
  ])("accepts %s", (uri) => {
    expect(isAcceptableRedirect(uri)).toBe(true);
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,hi",
    "file:///etc/passwd",
    "vbscript:msgbox",
    "blob:https://x.example/1",
    "http://evil.example/cb",
    "https://claude.ai@evil.example/api/mcp/auth_callback",
    "https://user:pw@x.example/cb",
    "https://x.example/cb#frag",
    "not a url",
    "",
  ])("rejects %s", (uri) => {
    expect(isAcceptableRedirect(uri)).toBe(false);
  });
});

describe("identifyProvider", () => {
  it.each([
    [["https://claude.ai/api/mcp/auth_callback"], "Claude"],
    [["https://claude.com/api/mcp/auth_callback"], "Claude"],
    [["https://chatgpt.com/connector/oauth/-cwjVrPzZbpc"], "ChatGPT"],
    [["https://ChatGPT.com/connector/oauth/abc"], "ChatGPT"],
    [["https://chatgpt.com/connector_platform_oauth_redirect"], "ChatGPT"],
    [["http://localhost:33418/callback"], "Local app (Claude Code, etc.)"],
    [["cursor://anysphere.cursor-mcp/oauth/callback"], "Cursor"],
    [["vscode://vscode.github-authentication/did-authenticate"], "VS Code"],
    [["https://vscode.dev/redirect"], "VS Code"],
  ])("%s → %s", (uris, name) => {
    expect(identifyProvider(uris)).toBe(name);
  });

  it("does not trust lookalike hosts", () => {
    expect(identifyProvider(["https://chatgpt.com.evil.example/connector/oauth/x"])).toBeNull();
    expect(identifyProvider(["https://evil.example/api/mcp/auth_callback"])).toBeNull();
  });

  it("returns null for an unknown https client", () => {
    expect(identifyProvider(["https://new-app.example/cb"])).toBeNull();
  });

  it("returns null when redirects span providers or include an unknown one", () => {
    expect(
      identifyProvider(["https://claude.ai/api/mcp/auth_callback", "https://chatgpt.com/connector/oauth/x"])
    ).toBeNull();
    expect(
      identifyProvider(["https://claude.ai/api/mcp/auth_callback", "https://new-app.example/cb"])
    ).toBeNull();
  });

  it("loopback entries don't dilute a named provider (VS Code registers both)", () => {
    expect(
      identifyProvider([
        "https://vscode.dev/redirect",
        "https://insiders.vscode.dev/redirect",
        "http://127.0.0.1:33418/",
        "http://localhost:33418/",
      ])
    ).toBe("VS Code");
  });

  it("returns null for no redirects", () => {
    expect(identifyProvider([])).toBeNull();
  });
});

describe("parseKnownProviders", () => {
  it("parses Name=prefix|prefix;Name2=prefix and matches by prefix", () => {
    const extra = parseKnownProviders(
      "Gemini=https://gemini.google.com/mcp/|https://aistudio.google.com/cb; Zed=zed://"
    );
    expect(extra.map((p) => p.name)).toEqual(["Gemini", "Zed"]);
    const all = [...KNOWN_PROVIDERS, ...extra];
    expect(identifyProvider(["https://gemini.google.com/mcp/callback"], all)).toBe("Gemini");
    expect(identifyProvider(["zed://oauth/cb"], all)).toBe("Zed");
    expect(identifyProvider(["https://gemini.google.com/other"], all)).toBeNull();
  });

  it("ignores empty and malformed entries", () => {
    expect(parseKnownProviders("")).toEqual([]);
    expect(parseKnownProviders(";=x;NoPrefix=;  ")).toEqual([]);
  });
});

describe("custom schemes (review hardening)", () => {
  it.each(["cursor://anysphere.cursor-mcp/oauth/callback", "vscode://x/y", "vscode-insiders://x/y", "com.example.app:/cb"])(
    "accepts %s",
    (u) => expect(isAcceptableRedirect(u)).toBe(true)
  );
  it.each(["ms-msdt:/id PCWDiagnostic", "intent://evil.example/", "itms-services://?action=x", "chrome://settings", "mailto:a@b.c", "tel:1", "x:", "a:b", "view-source:https://x.example"])(
    "rejects %s",
    (u) => expect(isAcceptableRedirect(u)).toBe(false)
  );
});
