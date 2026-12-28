/**
 * Redirect-URI policy and known-provider registry for OAuth client registration.
 *
 * Registration is provider-agnostic: any standards-following MCP client may
 * register, because no token is ever issued without the TOTP consent gate.
 * The registry below does not grant anything. It only labels a client so the
 * consent page and alerts can say "this is ChatGPT" versus "unrecognized app,
 * did you start this?".
 */

export interface KnownProvider {
  name: string;
  match: (u: URL) => boolean;
}

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
/** Bare (non reverse-domain) schemes of MCP clients we know. Add here, with a test row in providers.test.ts. */
const BARE_NATIVE_SCHEMES = new Set(["cursor", "vscode", "vscode-insiders"]);
const FORBIDDEN_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "blob:", "about:", "ws:", "wss:", "ftp:"]);

function parse(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

/**
 * Whether a client may register this redirect URI.
 * - https: any host, no userinfo, no fragment
 * - http: loopback only (RFC 8252 §7.3, native apps such as Claude Code)
 * - native-app schemes: reverse-domain private-use schemes (RFC 8252 §7.1, must
 *   contain a dot, e.g. com.example.app:/cb) plus the few editors that ship
 *   bare schemes (cursor:, vscode:, vscode-insiders:)
 * Everything else is refused, including OS protocol handlers (ms-msdt:, intent:,
 * itms-services:, mailto:, chrome: ...) and javascript:, data:, file:.
 */
export function isAcceptableRedirect(uri: string): boolean {
  const u = parse(uri);
  if (!u) return false;
  if (u.username || u.password || u.hash || uri.includes("#")) return false;
  if (u.protocol === "https:") return u.hostname.length > 0;
  if (u.protocol === "http:") return LOOPBACK_HOSTS.includes(u.hostname);
  if (FORBIDDEN_SCHEMES.has(u.protocol)) return false;
  const scheme = u.protocol.slice(0, -1);
  return BARE_NATIVE_SCHEMES.has(scheme) || /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/.test(scheme);
}

function httpsAt(host: string, pathPrefix: string): (u: URL) => boolean {
  return (u) => u.protocol === "https:" && u.hostname === host && u.pathname.startsWith(pathPrefix);
}

function exactHttps(host: string, path: string): (u: URL) => boolean {
  return (u) => u.protocol === "https:" && u.hostname === host && u.pathname === path;
}

/** Built-in providers, checked in order. Hosts compare after URL normalisation (lowercase). */
export const KNOWN_PROVIDERS: KnownProvider[] = [
  {
    name: "Claude",
    match: (u) =>
      exactHttps("claude.ai", "/api/mcp/auth_callback")(u) ||
      exactHttps("claude.com", "/api/mcp/auth_callback")(u),
  },
  {
    name: "ChatGPT",
    match: (u) =>
      httpsAt("chatgpt.com", "/connector/oauth/")(u) ||
      exactHttps("chatgpt.com", "/connector_platform_oauth_redirect")(u),
  },
  {
    name: "Local app (Claude Code, etc.)",
    match: (u) => u.protocol === "http:" && LOOPBACK_HOSTS.includes(u.hostname),
  },
  { name: "Cursor", match: (u) => u.protocol === "cursor:" },
  {
    name: "VS Code",
    match: (u) =>
      u.protocol === "vscode:" ||
      u.protocol === "vscode-insiders:" ||
      exactHttps("vscode.dev", "/redirect")(u) ||
      exactHttps("insiders.vscode.dev", "/redirect")(u),
  },
];

/**
 * Parse extra providers from env: `Name=prefix|prefix;Name2=prefix`.
 * A prefix matches when scheme and host are equal and the path starts with the
 * prefix's path, so `https://x.example` never matches `https://x.example.evil`.
 */
export function parseKnownProviders(spec: string): KnownProvider[] {
  const out: KnownProvider[] = [];
  for (const entry of spec.split(";")) {
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    const name = entry.slice(0, eq).trim();
    const prefixes = entry
      .slice(eq + 1)
      .split("|")
      .map((p) => p.trim())
      .filter(Boolean)
      .map(parse)
      .filter((p): p is URL => p !== null);
    if (!name || prefixes.length === 0) continue;
    out.push({
      name,
      match: (u) =>
        prefixes.some(
          (p) =>
            u.protocol === p.protocol &&
            (p.host === "" || u.host === p.host) &&
            u.pathname.startsWith(p.pathname === "/" && p.host === "" ? "" : p.pathname)
        ),
    });
  }
  return out;
}

/**
 * The provider name when every redirect URI belongs to the same known provider;
 * null when unknown, mixed, or empty.
 */
export function identifyProvider(
  uris: string[],
  providers: KnownProvider[] = KNOWN_PROVIDERS
): string | null {
  if (uris.length === 0) return null;
  const names = new Set<string>();
  let loopbackName: string | null = null;
  for (const uri of uris) {
    const u = parse(uri);
    if (!u) return null;
    const p = providers.find((k) => k.match(u));
    if (!p) return null;
    // A loopback redirect only ever returns to the user's own machine, so it doesn't
    // dilute a named provider that also registers one (VS Code does this).
    if (u.protocol === "http:" && LOOPBACK_HOSTS.includes(u.hostname)) loopbackName = p.name;
    else names.add(p.name);
  }
  if (names.size === 1) return [...names][0];
  if (names.size === 0) return loopbackName;
  return null;
}
