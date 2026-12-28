import { describe, it, expect } from "vitest";
import { parseZones, inFolder, normalizeFolder, stripQmdPrefix } from "../src/search/zones.js";

describe("search zones", () => {
  it("parses name=folder pairs and normalizes folders", () => {
    expect(parseZones(" daily = journal/daily/ ,projects=./work/projects")).toEqual({
      daily: "journal/daily",
      projects: "work/projects",
    });
    expect(parseZones("")).toEqual({});
  });

  it("rejects malformed entries", () => {
    for (const bad of ["daily", "=x", "a b=x", "x=", "x=../out", "x=a/../../b"]) {
      expect(() => parseZones(bad)).toThrow(/SEARCH_ZONES/);
    }
  });

  it("matches folders by path prefix, not substring", () => {
    expect(inFolder("qmd://any-collection/work/projects/a.md", "work/projects")).toBe(true);
    expect(inFolder("work/projects", "work/projects")).toBe(true);
    expect(inFolder("Work/Projects/a.md", "work/projects")).toBe(true);
    expect(inFolder("old/work/projects/a.md", "work/projects")).toBe(false);
    expect(inFolder("work/projects-old/a.md", "work/projects")).toBe(false);
    expect(inFolder("anything.md", "")).toBe(true);
  });

  it("strips any collection's qmd prefix", () => {
    expect(stripQmdPrefix("qmd://my-vault/a/b.md")).toBe("a/b.md");
    expect(stripQmdPrefix("a/b.md")).toBe("a/b.md");
    expect(normalizeFolder("/a//b/")).toBe("a/b");
  });
});
