import { describe, it, expect } from "vitest";
import {
  maskCode,
  resolveLink,
  rewriteLinks,
  compileGlobs,
} from "../src/links.js";

const BASE = [
  "00-meta/AGENTS.md",
  "00-meta/README.md",
  "35-playbooks/README.md",
  "35-playbooks/old-name.md",
  "20-context/a/overview.md",
  "20-context/b/overview.md",
  "notes/source.md",
];

function run(
  text: string,
  o: { from: string; to: string; source?: string; paths?: string[] }
) {
  const oldPaths = [...new Set([...(o.paths ?? BASE), o.from])];
  const newPaths = oldPaths.map((p) => (p === o.from ? o.to : p));
  const source = o.source ?? "notes/source.md";
  return rewriteLinks(text, {
    oldPath: o.from,
    newPath: o.to,
    sourceOld: source,
    sourceNew: source === o.from ? o.to : source,
    oldPaths,
    newPaths,
  });
}

const OLD = "35-playbooks/old-name.md";

describe("maskCode", () => {
  it("blanks fenced blocks and inline code but keeps length", () => {
    const t = "a [[x]]\n```\n[[y]]\n```\n`[[z]]` b [[w]]";
    const m = maskCode(t);
    expect(m.length).toBe(t.length);
    expect(m).toContain("[[x]]");
    expect(m).toContain("[[w]]");
    expect(m).not.toContain("[[y]]");
    expect(m).not.toContain("[[z]]");
  });

  it("does not treat ```inline``` on one line as the start of a block", () => {
    const m = maskCode("```code``` [[k]]\n[[after]]");
    expect(m).toContain("[[k]]");
    expect(m).toContain("[[after]]");
  });

  it("handles ~~~ fences and longer closing fences", () => {
    const m = maskCode("~~~\n[[a]]\n~~~~\n[[b]]");
    expect(m).not.toContain("[[a]]");
    expect(m).toContain("[[b]]");
  });
});

describe("resolveLink", () => {
  it("resolves a unique bare name", () => {
    expect(resolveLink("AGENTS", "notes/source.md", BASE)).toEqual({
      status: "ok",
      path: "00-meta/AGENTS.md",
    });
  });

  it("reports duplicate bare names as ambiguous", () => {
    const r = resolveLink("README", "notes/source.md", BASE);
    expect(r.status).toBe("ambiguous");
    if (r.status === "ambiguous") expect(r.candidates).toHaveLength(2);
  });

  it("resolves vault-root paths, suffix paths and relative paths", () => {
    expect(resolveLink("35-playbooks/README", "x.md", BASE)).toMatchObject({
      status: "ok",
      path: "35-playbooks/README.md",
    });
    expect(resolveLink("a/overview", "x.md", BASE)).toMatchObject({
      status: "ok",
      path: "20-context/a/overview.md",
    });
    expect(
      resolveLink("../00-meta/AGENTS", "35-playbooks/x.md", BASE)
    ).toMatchObject({ status: "ok", path: "00-meta/AGENTS.md" });
  });

  it("is case-insensitive and ignores URLs and unknown notes", () => {
    expect(resolveLink("agents", "x.md", BASE)).toMatchObject({ status: "ok" });
    expect(resolveLink("https://example.com/a", "x.md", BASE).status).toBe(
      "none"
    );
    expect(resolveLink("nope", "x.md", BASE).status).toBe("none");
  });
});

describe("rewriteLinks", () => {
  it("rewrites path-qualified links in every form, keeping suffixes", () => {
    const text = [
      "[[35-playbooks/old-name]]",
      "[[35-playbooks/old-name|alias]]",
      "[[35-playbooks/old-name#Sec]]",
      "![[35-playbooks/old-name]]",
      "| [[35-playbooks/old-name\\|tbl]] |",
      "[[35-playbooks/old-name#^blk|x]]",
      "[[35-playbooks/old-name.md]]",
    ].join(" ");
    const r = run(text, { from: OLD, to: "40-references/new-name.md" });
    expect(r.count).toBe(7);
    expect(r.text).toBe(
      [
        "[[40-references/new-name]]",
        "[[40-references/new-name|alias]]",
        "[[40-references/new-name#Sec]]",
        "![[40-references/new-name]]",
        "| [[40-references/new-name\\|tbl]] |",
        "[[40-references/new-name#^blk|x]]",
        "[[40-references/new-name.md]]",
      ].join(" ")
    );
  });

  it("leaves a bare link alone when only the folder changes", () => {
    const r = run("[[old-name]]", { from: OLD, to: "archive/old-name.md" });
    expect(r.count).toBe(0);
    expect(r.text).toBe("[[old-name]]");
  });

  it("renames a bare link when the file name changes", () => {
    const r = run("[[old-name|x]] and [[old-name#H]]", {
      from: OLD,
      to: "35-playbooks/renamed.md",
    });
    expect(r.text).toBe("[[renamed|x]] and [[renamed#H]]");
  });

  it("switches a bare link to a path when the new name would be ambiguous", () => {
    const r = run("[[old-name]]", { from: OLD, to: "35-playbooks/overview.md" });
    expect(r.text).toBe("[[35-playbooks/overview]]");
  });

  it("rewrites relative links so they still resolve", () => {
    const a = run("[[./old-name]]", {
      from: OLD,
      to: "archive/old-name.md",
      source: "35-playbooks/x.md",
      paths: [...BASE, "35-playbooks/x.md"],
    });
    expect(a.text).toBe("[[../archive/old-name]]");
    const b = run("[[../35-playbooks/old-name#H]]", {
      from: OLD,
      to: "archive/old-name.md",
      source: "00-meta/AGENTS.md",
    });
    expect(b.text).toBe("[[../archive/old-name#H]]");
  });

  it("never touches links inside code", () => {
    const text = "`[[35-playbooks/old-name]]`\n```\n[[35-playbooks/old-name]]\n```";
    const r = run(text, { from: OLD, to: "archive/old-name.md" });
    expect(r.count).toBe(0);
    expect(r.text).toBe(text);
  });

  it("rewrites markdown links to notes but not external ones", () => {
    const r = run(
      "[a](35-playbooks/old-name.md#h) [b](https://example.com/old-name.md) [c](./old-name.md)",
      {
        from: OLD,
        to: "archive/old-name.md",
        source: "35-playbooks/x.md",
        paths: [...BASE, "35-playbooks/x.md"],
      }
    );
    expect(r.text).toBe(
      "[a](archive/old-name.md#h) [b](https://example.com/old-name.md) [c](../archive/old-name.md)"
    );
  });

  it("adjusts the moved note's own relative links and self-links", () => {
    const text = "[[../00-meta/AGENTS]] [[old-name]] [[./README]] [[35-playbooks/old-name#H]]";
    const r = run(text, {
      from: OLD,
      to: "archive/deep/old-name.md",
      source: OLD,
    });
    expect(r.text).toBe(
      "[[../../00-meta/AGENTS]] [[old-name]] [[../../35-playbooks/README]] [[archive/deep/old-name#H]]"
    );
  });

  it("reports ambiguous links that might mean the moved note, and leaves them", () => {
    const r = run("[[README]]", {
      from: "35-playbooks/README.md",
      to: "35-playbooks/readme-new.md",
    });
    expect(r.count).toBe(0);
    expect(r.ambiguous).toBe(1);
    expect(r.text).toBe("[[README]]");
  });

  it("rewrites links inside frontmatter values without touching anything else", () => {
    const text =
      '---\nrelated: ["[[35-playbooks/old-name]]"]\nlast-updated: 2026-04-30\n---\nbody';
    const r = run(text, { from: OLD, to: "archive/old-name.md" });
    expect(r.text).toBe(
      '---\nrelated: ["[[archive/old-name]]"]\nlast-updated: 2026-04-30\n---\nbody'
    );
  });

  it("ignores same-note anchors", () => {
    const r = run("[[#Heading]]", { from: OLD, to: "archive/old-name.md" });
    expect(r.count).toBe(0);
  });
});

describe("compileGlobs", () => {
  const m = compileGlobs("10-identity/**, **/decisions.md ,60-daily/**,a/*.md");
  it("matches ** across folders and * within one folder", () => {
    expect(m("10-identity/mike.md")).toBe(true);
    expect(m("20-context/x/decisions.md")).toBe(true);
    expect(m("decisions.md")).toBe(true);
    expect(m("60-daily/2026-01-01.md")).toBe(true);
    expect(m("a/b.md")).toBe(true);
    expect(m("a/b/c.md")).toBe(false);
    expect(m("20-context/x/decisions-old.md")).toBe(false);
    expect(m("notes/a.md")).toBe(false);
  });
  it("an empty list protects nothing", () => {
    expect(compileGlobs("")("10-identity/mike.md")).toBe(false);
  });
});

describe("rewriteLinks with non-markdown files", () => {
  const ASSETS = [
    ...BASE,
    "assets/img/logo.png",
    "assets/docs/spec.pdf",
    "notes/foo.v2.md",
  ];
  const IMG = "assets/img/logo.png";

  it("resolves asset links by exact file name, and note links with dots via .md", () => {
    expect(resolveLink("logo.png", "notes/source.md", ASSETS)).toEqual({
      status: "ok",
      path: IMG,
    });
    expect(resolveLink("assets/img/logo.png", "notes/source.md", ASSETS)).toEqual({
      status: "ok",
      path: IMG,
    });
    expect(resolveLink("../assets/img/logo.png", "notes/source.md", ASSETS)).toEqual({
      status: "ok",
      path: IMG,
    });
    expect(resolveLink("foo.v2", "notes/source.md", ASSETS)).toEqual({
      status: "ok",
      path: "notes/foo.v2.md",
    });
    // [[logo]] means logo.md, never logo.png
    expect(resolveLink("logo", "notes/source.md", ASSETS)).toEqual({ status: "none" });
  });

  it("rewrites embeds, wikilinks and markdown image links to a moved asset", () => {
    const text = [
      "bare ![[logo.png]] | sized ![[logo.png|200]]",
      "path ![[assets/img/logo.png]] | rel [[../assets/img/logo.png|logo]]",
      "md ![alt](../assets/img/logo.png) | root [x](assets/img/logo.png)",
      "pdf [[spec.pdf]]",
      "`![[assets/img/logo.png]]` in code",
    ].join("\n");
    const r = run(text, { from: IMG, to: "brand/logo.png", paths: ASSETS });
    expect(r.text).toContain("bare ![[logo.png]]"); // folder-only move: bare still valid
    expect(r.text).toContain("sized ![[logo.png|200]]");
    expect(r.text).toContain("path ![[brand/logo.png]]");
    expect(r.text).toContain("rel [[../brand/logo.png|logo]]");
    expect(r.text).toContain("md ![alt](../brand/logo.png)");
    expect(r.text).toContain("root [x](brand/logo.png)");
    expect(r.text).toContain("pdf [[spec.pdf]]");
    expect(r.text).toContain("`![[assets/img/logo.png]]` in code");
    expect(r.count).toBe(4);
  });

  it("renames bare asset links and never appends .md", () => {
    const r = run("![[logo.png]] ![](../assets/img/logo.png)", {
      from: IMG,
      to: "assets/img/mark.png",
      paths: ASSETS,
    });
    expect(r.text).toBe("![[mark.png]] ![](../assets/img/mark.png)");
  });

  it("keeps percent-encoding in markdown links to assets", () => {
    const paths = [...BASE, "assets/my logo.png"];
    const r = run("![x](../assets/my%20logo.png)", {
      from: "assets/my logo.png",
      to: "brand/my logo.png",
      paths,
    });
    expect(r.text).toBe("![x](../brand/my%20logo.png)");
  });

  it("reports ambiguous asset names and leaves them", () => {
    const paths = [...ASSETS, "other/logo.png"];
    const r = run("![[logo.png]]", { from: IMG, to: "brand/logo.png", paths });
    expect(r.text).toBe("![[logo.png]]");
    expect(r.ambiguous).toBe(1);
  });

  it("follows bare markdown links (Obsidian shortest-path form)", () => {
    const r1 = run("![](logo.png)", { from: IMG, to: "brand/logo.png", paths: ASSETS });
    expect(r1.text).toBe("![](logo.png)"); // still unique by name
    expect(r1.matched).toBe(1);
    const r2 = run("![](logo.png)", { from: IMG, to: "brand/mark.png", paths: ASSETS });
    expect(r2.text).toBe("![](mark.png)");
  });

  it("does not let a non-md file clash with a note's bare name", () => {
    const paths = [...BASE, "LICENSE"];
    const r = run("[[old-name]]", { from: OLD, to: "35-playbooks/LICENSE.md", paths });
    expect(r.text).toBe("[[LICENSE]]");
  });

  it("adjusts a moved note's own relative embeds of assets", () => {
    const r = run("![[../assets/img/logo.png]] ![](../assets/img/logo.png)", {
      from: "notes/source.md",
      to: "deep/er/source.md",
      source: "notes/source.md",
      paths: ASSETS,
    });
    expect(r.text).toBe(
      "![[../../assets/img/logo.png]] ![](../../assets/img/logo.png)"
    );
  });
});
