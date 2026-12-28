/**
 * Semantic search tools using QMD (Query Markup Documents).
 * Provides BM25 keyword search, vector similarity search, and hybrid search.
 * 
 * Consolidated to reduce tool count for Claude.ai tool cap limitations.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  isQmdAvailable,
  qmdSearch,
  qmdVectorSearch,
  qmdStatus,
  qmdUpdateIndex,
} from "../search/qmd.js";
import { listFiles } from "../vault.js";
import { getConfig } from "../config.js";
import { parseZones, normalizeFolder, stripQmdPrefix } from "../search/zones.js";

/** Build the folder/zone part of the vault_search schema from config. */
function searchScope() {
  const zones = parseZones(getConfig().SEARCH_ZONES);
  const names = Object.keys(zones);
  const description =
    names.length > 0
      ? `Restrict results with 'folder' (any vault-relative folder) or 'zone' (a named folder): ${names
          .map((n) => `${n} = ${zones[n]}/`)
          .join(", ")}.`
      : "Restrict results with 'folder' (any vault-relative folder).";
  const zoneSchema: { zone?: z.ZodOptional<z.ZodEnum<[string, ...string[]]>> } =
    names.length > 0
      ? {
          zone: z
            .enum(names as [string, ...string[]])
            .optional()
            .describe("Named folder to restrict results to (see the tool description)"),
        }
      : {};
  return { zones, description, zoneSchema };
}

export function registerSemanticTools(server: McpServer): void {
  const scope = searchScope();
  // Unified search tool - consolidates keyword and vector search
  // Note: hybrid mode disabled until better hardware (requires local LLM inference)
  server.registerTool(
    "vault_search",
    {
      title: "Search Vault (Unified)",
      description: `Search vault with multiple modes. 'vector' (default) = semantic similarity via embeddings, best for conceptual queries. 'keyword' = BM25 text matching, best for exact terms/names. ${scope.description}`,
      inputSchema: {
        query: z.string().describe("Search query"),
        mode: z
          .enum(["keyword", "vector"])
          .default("vector")
          .describe("Search mode: 'vector' (semantic similarity, default), 'keyword' (BM25 exact matching)"),
        folder: z
          .string()
          .optional()
          .describe("Vault-relative folder to restrict results to, e.g. 'projects/alpha'"),
        ...scope.zoneSchema,
        max_results: z
          .number()
          .int()
          .min(1)
          .default(10)
          .describe("Maximum number of results to return"),
        search_filenames: z
          .boolean()
          .default(false)
          .describe("Also search file paths/names (keyword mode only). Finds files where query matches the filename even if not in content."),
      },
    },
    async (args) => {
      const { query, mode, max_results, search_filenames } = args;
      const zone = (args as { zone?: string }).zone;
      try {
        const folder = normalizeFolder(
          args.folder ?? (zone ? scope.zones[zone] ?? "" : "")
        );
        if (folder.split("/").includes("..")) {
          throw new Error(`folder must stay inside the vault: ${args.folder}`);
        }
        if (!(await isQmdAvailable())) {
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: "QMD is not available. Install with: npm install -g @tobilu/qmd",
              },
            ],
          };
        }

        let results;
        let engine: string;

        switch (mode) {
          case "vector": {
            results = await qmdVectorSearch(query, { maxResults: max_results, folder });
            engine = "qmd-vector";
            
            if (results.length === 0) {
              const status = await qmdStatus();
              if (!status.hasEmbeddings) {
                return {
                  content: [
                    {
                      type: "text" as const,
                      text: JSON.stringify(
                        {
                          query,
                          mode,
                          error: "No embeddings found. Run 'qmd embed' to generate vector embeddings.",
                          suggestion: "Use mode='keyword' for keyword-based search instead.",
                        },
                        null,
                        2
                      ),
                    },
                  ],
                };
              }
            }
            break;
          }

          case "keyword":
          default: {
            results = await qmdSearch(query, { maxResults: max_results, folder });
            engine = "qmd-bm25";
            
            // Also search filenames if requested
            if (search_filenames) {
              const filenameMatches = await searchFilenames(query, folder, max_results);
              // Merge filename matches, avoiding duplicates
              const existingPaths = new Set(results.map(r => r.file));
              for (const match of filenameMatches) {
                if (!existingPaths.has(match.file)) {
                  results.push(match);
                }
              }
              // Re-sort by score and limit
              results = results
                .sort((a, b) => b.score - a.score)
                .slice(0, max_results);
              engine = "qmd-bm25+filenames";
            }
            break;
          }
        }

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  query,
                  mode,
                  folder: folder || "all",
                  ...(zone ? { zone } : {}),
                  engine,
                  total: results.length,
                  results: results.map((r) => ({
                    file: stripQmdPrefix(r.file),
                    score: Math.round(r.score * 100) + "%",
                    title: r.title,
                    snippet: r.snippet,
                  })),
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // Search status tool
  server.registerTool(
    "vault_search_status",
    {
      title: "Search Index Status",
      description:
        "Check the status of the vault search index (QMD). Shows whether the index exists, when it was last updated, and if embeddings are available for vector search.",
      inputSchema: {},
    },
    async () => {
      try {
        if (!(await isQmdAvailable())) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(
                  {
                    available: false,
                    error: "QMD is not installed. Install with: npm install -g @tobilu/qmd",
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        const status = await qmdStatus();
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  available: true,
                  ...status,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // Search index update tool
  server.registerTool(
    "vault_search_update",
    {
      title: "Update Search Index",
      description:
        "Update the vault search index to reflect recent file changes. Run this after adding or modifying many files to ensure search results are current.",
      inputSchema: {},
    },
    async () => {
      try {
        if (!(await isQmdAvailable())) {
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: "QMD is not available. Install with: npm install -g @tobilu/qmd",
              },
            ],
          };
        }

        const output = await qmdUpdateIndex();
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  success: true,
                  message: output.trim() || "Index updated",
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );
}


/**
 * Search for files where the query matches the filename/path.
 * Returns results in QmdSearchResult format for easy merging.
 */
async function searchFilenames(
  query: string,
  folder: string = "",
  maxResults: number = 10
): Promise<Array<{ docid: string; score: number; file: string; title: string; snippet: string }>> {
  const files = await listFiles(folder, { recursive: true });
  
  // Normalize query for matching
  const queryLower = query.toLowerCase();
  const queryTerms = queryLower.split(/[\s\-_]+/).filter(t => t.length > 0);
  
  const matches: Array<{ file: string; score: number; title: string }> = [];
  
  for (const file of files) {
    if (!file.path.endsWith(".md")) continue;
    
    const pathLower = file.path.toLowerCase();
    const filename = file.path.split("/").pop() || "";
    const filenameLower = filename.toLowerCase();
    
    // Score based on how many query terms match in the filename
    let matchCount = 0;
    for (const term of queryTerms) {
      if (filenameLower.includes(term) || pathLower.includes(term)) {
        matchCount++;
      }
    }
    
    if (matchCount > 0) {
      // Score: proportion of query terms matched, boosted by exact match
      let score = matchCount / queryTerms.length;
      if (filenameLower.includes(queryLower.replace(/\s+/g, "-"))) {
        score = Math.min(1, score + 0.3); // Boost for near-exact match
      }
      
      matches.push({
        file: file.path,
        score,
        title: filename.replace(".md", ""),
      });
    }
  }
  
  // Sort by score descending, take top N
  return matches
    .sort((a, b) => b.score - a.score)
    .slice(0, maxResults)
    .map(m => ({
      docid: m.file,
      score: m.score,
      file: m.file,
      title: m.title,
      snippet: `[Matched in filename: ${m.title}]`,
    }));
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}
