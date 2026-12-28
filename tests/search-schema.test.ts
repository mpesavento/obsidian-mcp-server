import { describe, it, expect, beforeEach, vi } from "vitest";
import * as os from "node:os";

process.env.VAULT_PATH = os.tmpdir();
process.env.AGENT_NAME_DEFAULT = "test-agent";

async function listSearchTool(zones: string | undefined) {
  vi.resetModules();
  // Empty string, not delete: dotenv would refill an unset var from a local .env.
  process.env.SEARCH_ZONES = zones ?? "";
  const { createServer } = await import("../src/server.js");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createServer();
  await server.connect(a);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(b);
  const { tools } = await client.listTools();
  await client.close();
  return tools;
}

describe("vault tools carry no built-in folder structure", () => {
  beforeEach(() => vi.resetModules());

  it("without SEARCH_ZONES, vault_search has only the generic folder filter", async () => {
    const tools = await listSearchTool(undefined);
    const t = tools.find((x) => x.name === "vault_search")!;
    const props = (t.inputSchema as { properties: Record<string, unknown> }).properties;
    expect(props.folder).toBeDefined();
    expect(props.zone).toBeUndefined();
    // No tool description or schema names a specific vault's folders or owner.
    const all = JSON.stringify(tools);
    for (const s of ["10-identity", "60-daily", "00-meta", "20-context", "exobrain", "Mike"]) {
      expect(all).not.toContain(s);
    }
  });

  it("SEARCH_ZONES adds a zone enum listing the configured folders", async () => {
    const tools = await listSearchTool("daily=journal/daily,projects=work/projects");
    const t = tools.find((x) => x.name === "vault_search")!;
    const props = (t.inputSchema as { properties: Record<string, { enum?: string[] }> }).properties;
    expect(props.zone.enum).toEqual(["daily", "projects"]);
    expect(t.description).toContain("daily = journal/daily/");
  });
});
