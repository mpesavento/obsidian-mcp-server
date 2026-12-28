import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";

const TEST_VAULT = path.join(os.tmpdir(), `vault-move-links-${Date.now()}`);
process.env.VAULT_PATH = TEST_VAULT;
process.env.AGENT_NAME_DEFAULT = "test-agent";
// Defaults protect nothing; name folders explicitly, as a deployment would.
process.env.MOVE_PROTECTED_PATHS = "10-identity/**,**/decisions.md";
process.env.LINK_REWRITE_SKIP = "60-daily/**";

const { moveNote, writeNote, readNote, VaultError } = await import(
  "../src/vault.js"
);

async function put(rel: string, text: string) {
  const full = path.join(TEST_VAULT, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, text, "utf-8");
}
const get = (rel: string) => fs.readFile(path.join(TEST_VAULT, rel), "utf-8");
const exists = (rel: string) =>
  fs
    .access(path.join(TEST_VAULT, rel))
    .then(() => true)
    .catch(() => false);

const TARGET = [
  "---",
  "type: context",
  "last-updated: 2026-04-30",
  "---",
  "# Target",
  "",
  "## Section",
  "",
  "See [[../other/sibling]].",
  "",
].join("\n");

const LINKER = [
  "---",
  'related: ["[[notes/target]]"]',
  "last-updated: 2026-04-30",
  "created: 2026-04-01T10:00:00-07:00",
  "---",
  "bare [[target]] | path [[notes/target#Section|see]] | embed ![[notes/target]] | rel [[../notes/target]]",
  "`[[notes/target]]` in code",
  "[md](notes/target.md)",
  "",
].join("\n");

beforeEach(async () => {
  await fs.mkdir(TEST_VAULT, { recursive: true });
  await put("notes/target.md", TARGET);
  await put("other/sibling.md", "sibling\n");
  await put("other/linker.md", LINKER);
  await put("10-identity/mike.md", "---\ntype: identity\n---\nSee [[notes/target]].\n");
  await put("60-daily/2026-10-14.md", "See [[notes/target]] and [[target]].\n");
});

afterEach(async () => {
  await fs.rm(TEST_VAULT, { recursive: true, force: true });
});

describe("moveNote link rewriting", () => {
  it("rewrites inbound links, preserves frontmatter bytes, skips protected notes", async () => {
    const r = await moveNote("notes/target.md", "archive/2026/target.md");

    expect(await exists("notes/target.md")).toBe(false);
    expect(await exists("archive/2026/target.md")).toBe(true);

    const linker = await get("other/linker.md");
    expect(linker).toContain('related: ["[[archive/2026/target]]"]');
    expect(linker).toContain("bare [[target]]"); // folder-only move: bare name still valid
    expect(linker).toContain("[[archive/2026/target#Section|see]]");
    expect(linker).toContain("![[archive/2026/target]]");
    expect(linker).toContain("[[../archive/2026/target]]");
    expect(linker).toContain("`[[notes/target]]` in code"); // code untouched
    expect(linker).toContain("[md](archive/2026/target.md)");
    // Frontmatter is not re-serialized: bare dates stay bare, offsets stay put.
    expect(linker).toContain("last-updated: 2026-04-30\n");
    expect(linker).toContain("created: 2026-04-01T10:00:00-07:00\n");
    expect(linker).not.toContain("modified:");

    // Protected zones are reported, not edited.
    expect(await get("10-identity/mike.md")).toContain("[[notes/target]]");
    expect(await get("60-daily/2026-10-14.md")).toContain("[[notes/target]]");
    expect(r.protectedSkipped.map((x) => x.path).sort()).toEqual([
      "10-identity/mike.md",
      "60-daily/2026-10-14.md",
    ]);

    expect(r.rewritten.find((x) => x.path === "other/linker.md")?.count).toBe(5);
    expect(r.errors).toEqual([]);

    // The moved note's own relative link still points at the same sibling.
    const moved = await get("archive/2026/target.md");
    expect(moved).toContain("[[../../other/sibling]]");
    expect(moved).toContain("last-updated: 2026-04-30\n");
  });

  it("renames bare links when the file name changes", async () => {
    await moveNote("notes/target.md", "notes/renamed.md");
    const linker = await get("other/linker.md");
    expect(linker).toContain("bare [[renamed]]");
    expect(linker).toContain("[[notes/renamed#Section|see]]");
  });

  it("dry_run reports the plan and changes nothing", async () => {
    const before = await get("other/linker.md");
    const r = await moveNote("notes/target.md", "archive/target.md", {
      dryRun: true,
    });
    expect(r.dryRun).toBe(true);
    expect(r.rewritten.length).toBeGreaterThan(0);
    expect(await get("other/linker.md")).toBe(before);
    expect(await exists("notes/target.md")).toBe(true);
    expect(await exists("archive/target.md")).toBe(false);
  });

  it("update_links: false is a plain move", async () => {
    const before = await get("other/linker.md");
    const r = await moveNote("notes/target.md", "archive/target.md", {
      updateLinks: false,
    });
    expect(r.rewritten).toEqual([]);
    expect(await get("other/linker.md")).toBe(before);
    expect(await exists("archive/target.md")).toBe(true);
  });

  it("refuses to overwrite an existing note", async () => {
    await put("archive/target.md", "precious\n");
    await expect(
      moveNote("notes/target.md", "archive/target.md")
    ).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
    expect(await get("archive/target.md")).toBe("precious\n");
    expect(await exists("notes/target.md")).toBe(true);
    expect(await get("other/linker.md")).toBe(LINKER);
  });

  it("rejects moving a note onto itself", async () => {
    await expect(
      moveNote("notes/target.md", "notes/target.md")
    ).rejects.toThrow(VaultError);
  });

  it("allows a case-only rename", async () => {
    await put("notes/Case.md", "x\n");
    await moveNote("notes/Case.md", "notes/case.md");
    expect(await exists("notes/case.md")).toBe(true);
  });

  it("reports ambiguous links and warns about a new duplicate name", async () => {
    await put("a/dup.md", "a\n");
    await put("b/dup.md", "b\n");
    await put("other/ambig.md", "[[dup]]\n");
    const r = await moveNote("a/dup.md", "c/dup.md");
    expect(await get("other/ambig.md")).toBe("[[dup]]\n");
    expect(r.ambiguous.map((x) => x.path)).toContain("other/ambig.md");
    expect(r.warnings.join(" ")).toContain("already named");
  });

  it("still moves a note with no inbound links", async () => {
    const r = await moveNote("other/sibling.md", "other/sibling2.md");
    expect(r.rewritten.map((x) => x.path)).not.toContain("other/sibling2.md");
    expect(await exists("other/sibling2.md")).toBe(true);
  });
});

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x0d, 0x0a, 0x00,
]);

describe("moveNote with non-markdown files", () => {
  beforeEach(async () => {
    await fs.mkdir(path.join(TEST_VAULT, "assets"), { recursive: true });
    await fs.writeFile(path.join(TEST_VAULT, "assets/logo.png"), PNG);
    await put(
      "other/uses-logo.md",
      "![[logo.png]] ![[assets/logo.png|120]] ![alt](../assets/logo.png)\n"
    );
    await put("60-daily/2026-12-28.md", "![[assets/logo.png]]\n");
    await put("other/html.md", '<img src="assets/logo.png">\n');
  });

  it("moves a PNG byte-for-byte, creates folders, rewrites links, skips protected", async () => {
    const r = await moveNote("assets/logo.png", "brand/kit/logo.png");
    expect(await exists("assets/logo.png")).toBe(false);
    const moved = await fs.readFile(path.join(TEST_VAULT, "brand/kit/logo.png"));
    expect(moved.equals(PNG)).toBe(true);

    expect(await get("other/uses-logo.md")).toBe(
      "![[logo.png]] ![[brand/kit/logo.png|120]] ![alt](../brand/kit/logo.png)\n"
    );
    expect(r.rewritten).toEqual([{ path: "other/uses-logo.md", count: 2 }]);
    expect(await get("60-daily/2026-12-28.md")).toBe("![[assets/logo.png]]\n");
    expect(r.protectedSkipped.map((x) => x.path)).toEqual(["60-daily/2026-12-28.md"]);
    // A mention outside a recognized link (HTML) is warned about, not edited.
    expect(r.warnings.join(" ")).toContain("other/html.md");
    expect(await get("other/html.md")).toBe('<img src="assets/logo.png">\n');
    expect(r.errors).toEqual([]);
  });

  it("renames an asset and its bare links", async () => {
    await moveNote("assets/logo.png", "assets/mark.png");
    expect(await get("other/uses-logo.md")).toContain("![[mark.png]]");
  });

  it("dry_run changes nothing", async () => {
    const r = await moveNote("assets/logo.png", "brand/logo.png", { dryRun: true });
    expect(r.rewritten.length).toBe(1);
    expect(await exists("assets/logo.png")).toBe(true);
    expect(await exists("brand")).toBe(false);
    expect(await get("other/uses-logo.md")).toContain("![[assets/logo.png|120]]");
  });

  it("refuses to overwrite an existing file", async () => {
    await fs.mkdir(path.join(TEST_VAULT, "brand"), { recursive: true });
    await fs.writeFile(path.join(TEST_VAULT, "brand/logo.png"), "precious");
    await expect(
      moveNote("assets/logo.png", "brand/logo.png")
    ).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
    expect(await get("brand/logo.png")).toBe("precious");
  });

  it("refuses to change a file's extension", async () => {
    await expect(
      moveNote("assets/logo.png", "assets/logo.jpg")
    ).rejects.toMatchObject({ code: "INVALID_EXTENSION" });
    await expect(
      moveNote("assets/logo.png", "assets/logo")
    ).rejects.toMatchObject({ code: "INVALID_EXTENSION" });
    await expect(
      moveNote("notes/target.md", "notes/target.png")
    ).rejects.toMatchObject({ code: "INVALID_EXTENSION" });
    // case-only extension change is fine
    await moveNote("assets/logo.png", "assets/logo.PNG");
    expect(await exists("assets/logo.PNG")).toBe(true);
  });

  it("refuses traversal, excluded dirs, directories and symlinks", async () => {
    await expect(
      moveNote("assets/logo.png", "../outside/logo.png")
    ).rejects.toMatchObject({ code: "PATH_TRAVERSAL" });
    await expect(
      moveNote("assets/logo.png", ".obsidian/logo.png")
    ).rejects.toMatchObject({ code: "EXCLUDED_DIR" });
    await fs.mkdir(path.join(TEST_VAULT, "folder.d"), { recursive: true });
    await expect(
      moveNote("folder.d", "folder2.d")
    ).rejects.toMatchObject({ code: "NOT_A_FILE" });
    await fs.symlink("/etc/hosts", path.join(TEST_VAULT, "assets/hosts.txt"));
    await expect(
      moveNote("assets/hosts.txt", "assets/hosts2.txt")
    ).rejects.toMatchObject({ code: "NOT_A_FILE" });
  });

  it("refuses a destination inside a symlinked folder that leaves the vault", async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "vault-outside-"));
    await fs.symlink(outside, path.join(TEST_VAULT, "escape"));
    await expect(
      moveNote("assets/logo.png", "escape/logo.png")
    ).rejects.toMatchObject({ code: "PATH_TRAVERSAL" });
    expect(await exists("assets/logo.png")).toBe(true);
    await fs.rm(outside, { recursive: true, force: true });
  });

  it("refuses excluded and hidden folders in any letter case", async () => {
    for (const to of [
      ".OBSIDIAN/plugins/x/logo.png",
      ".Trash/logo.png",
      "a/.GIT/logo.png",
      ".hidden/logo.png",
      "assets/.logo.png",
    ]) {
      await expect(moveNote("assets/logo.png", to)).rejects.toMatchObject({
        code: "EXCLUDED_DIR",
      });
    }
    await fs.mkdir(path.join(TEST_VAULT, ".obsidian/plugins/x"), { recursive: true });
    await fs.writeFile(path.join(TEST_VAULT, ".obsidian/plugins/x/data.json"), "{}");
    await expect(
      moveNote(".OBSIDIAN/plugins/x/data.json", "notes/data.json")
    ).rejects.toMatchObject({ code: "EXCLUDED_DIR" });
    await expect(readNote(".OBSIDIAN/x")).rejects.toMatchObject({ code: "EXCLUDED_DIR" });
    expect(await exists("assets/logo.png")).toBe(true);
  });

  it("warns about leftover mentions even when the same note had links rewritten", async () => {
    await put(
      "other/mixed.md",
      '![[assets/logo.png]] <img src="assets/logo.png"> ![](<../assets/logo.png>)\n'
    );
    const r = await moveNote("assets/logo.png", "brand/logo.png");
    expect(await get("other/mixed.md")).toContain("![[brand/logo.png]]");
    expect(r.warnings.join(" ")).toContain("other/mixed.md");
  });

  it("does not warn when every mention is a link that stays valid", async () => {
    await put("other/bare.md", "![[logo.png]]\n");
    await fs.rm(path.join(TEST_VAULT, "other/html.md"));
    const r = await moveNote("assets/logo.png", "brand/logo.png");
    expect(r.warnings.join(" ")).not.toContain("other/bare.md");
  });

  it("does not warn about file names inside code", async () => {
    await put("other/code.md", "![[assets/logo.png]] and `logo.png` in code\n");
    await fs.rm(path.join(TEST_VAULT, "other/html.md"));
    const r = await moveNote("assets/logo.png", "brand/logo.png");
    expect(r.warnings).toEqual([]);
  });

  it("uses the on-disk case of from_path so links are still rewritten", async () => {
    const r = await moveNote("ASSETS/LOGO.png", "brand/logo.png");
    expect(await exists("brand/logo.png")).toBe(true);
    expect(await get("other/uses-logo.md")).toContain("![[brand/logo.png|120]]");
    expect(r.warnings.join(" ")).not.toContain("already named");
    await moveNote("NOTES/TARGET", "notes/moved");
    expect(await get("other/linker.md")).toContain("[[notes/moved#Section|see]]");
  });

  it("renames an asset's case only", async () => {
    await moveNote("assets/logo.png", "assets/Logo.png");
    expect((await fs.readdir(path.join(TEST_VAULT, "assets")))).toContain("Logo.png");
    expect(await get("other/uses-logo.md")).toContain("![[assets/Logo.png|120]]");
  });

  it("refuses moves into or out of MOVE_PROTECTED_PATHS, in any case or spelling", async () => {
    for (const [from, to] of [
      ["assets/logo.png", "10-identity/logo.png"],
      ["assets/logo.png", "10-IDENTITY/media/logo.png"],
      ["assets/logo.png", "notes/../10-identity/logo.png"],
      ["10-identity/mike.md", "notes/mike.md"],
      ["notes/target.md", "20-context/x/decisions.md"],
    ]) {
      await expect(moveNote(from, to)).rejects.toMatchObject({ code: "PROTECTED_PATH" });
    }
    await expect(
      moveNote("10-identity/mike.md", "notes/mike.md", { dryRun: true })
    ).rejects.toMatchObject({ code: "PROTECTED_PATH" });
    expect(await exists("10-identity/mike.md")).toBe(true);
    expect(await exists("assets/logo.png")).toBe(true);
  });

  it("LINK_REWRITE_SKIP only skips link edits; files there can still move", async () => {
    await moveNote("60-daily/2026-12-28.md", "90-archive/2026-12-28.md");
    expect(await exists("90-archive/2026-12-28.md")).toBe(true);
  });

  it("still finds a missing file as NOT_FOUND", async () => {
    await expect(
      moveNote("assets/nope.png", "assets/nope2.png")
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("writeNote frontmatter handling", () => {
  it("keeps existing frontmatter when none is passed", async () => {
    await writeNote("wn.md", "one", {
      frontmatter: { type: "playbook", tags: ["a", "b"] },
    });
    await writeNote("wn.md", "two");
    const n = await readNote("wn.md");
    expect(n.content.trim()).toBe("two");
    expect(n.frontmatter.type).toBe("playbook");
    expect(n.frontmatter.tags).toEqual(["a", "b"]);
  });

  it("treats an empty frontmatter object as 'not provided'", async () => {
    await writeNote("wn.md", "one", { frontmatter: { type: "playbook" } });
    await writeNote("wn.md", "two", { frontmatter: {} });
    expect((await readNote("wn.md")).frontmatter.type).toBe("playbook");
  });

  it("replaces existing fields when frontmatter is passed", async () => {
    await writeNote("wn.md", "one", {
      frontmatter: { type: "playbook", tags: ["a"] },
    });
    await writeNote("wn.md", "two", { frontmatter: { type: "reference" } });
    const n = await readNote("wn.md");
    expect(n.frontmatter.type).toBe("reference");
    expect(n.frontmatter.tags).toBeUndefined();
    expect(n.frontmatter.created).toBeDefined(); // auto-managed fields survive
  });
});
