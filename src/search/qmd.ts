/**
 * QMD (Query Markup Documents) search integration.
 * Provides BM25 keyword search and semantic vector search via QMD CLI.
 */

import { spawn } from "node:child_process";
import { getConfig } from "../config.js";
import { inFolder } from "./zones.js";

export interface QmdSearchResult {
  docid: string;
  score: number;
  file: string;
  title: string;
  snippet: string;
}

export interface QmdSearchOptions {
  maxResults?: number;
  collection?: string;
  /** Vault-relative folder to restrict results to ("" or undefined: whole vault). */
  folder?: string;
}


/**
 * Resolve the qmd binary. Honors QMD_BIN if set (absolute path or name on PATH),
 * otherwise falls back to "qmd" from PATH.
 *
 * Why: when this server runs under systemd, the unit's PATH does not include
 * ~/.local/bin or ~/.npm-global/bin by default — so spawn("qmd") ENOENTs even
 * when qmd is installed and works in the user's shell. Setting QMD_BIN in the
 * unit (or .env) sidesteps the systemd-PATH gotcha entirely.
 */
function getQmdBin(): string {
  return process.env.QMD_BIN || "qmd";
}

/**
 * Check if QMD CLI is available
 */
export async function isQmdAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn(getQmdBin(), ["--help"], {
      stdio: ["ignore", "ignore", "ignore"],
    });
    proc.on("error", () => resolve(false));
    proc.on("exit", (code) => resolve(code === 0));
  });
}

/**
 * Get collection name for the vault
 */
export function getCollectionName(): string {
  // The vault must be indexed under this name: qmd collection add <vault_path> --name <name>
  return process.env.QMD_COLLECTION || "vault";
}

/**
 * Run QMD search (BM25 keyword search)
 */
export async function qmdSearch(
  query: string,
  options: QmdSearchOptions = {}
): Promise<QmdSearchResult[]> {
  const { maxResults = 10, collection, folder } = options;
  // With a folder filter, fetch more so filtering still fills maxResults.
  const fetchN = folder ? Math.min(maxResults * 5, 200) : maxResults;
  const collectionName = collection || getCollectionName();

  const args = ["search", query, "-c", collectionName, "-n", String(fetchN), "--json"];

  const output = await runQmd(args);
  
  if (!output || output.trim() === "No results found.") {
    return [];
  }

  try {
    let results: QmdSearchResult[] = JSON.parse(output);
    
    if (folder) results = results.filter((r) => inFolder(r.file, folder));
    return results.slice(0, maxResults);
  } catch {
    // If JSON parse fails, return empty
    return [];
  }
}

/**
 * Run QMD vector search (semantic similarity)
 */
export async function qmdVectorSearch(
  query: string,
  options: QmdSearchOptions = {}
): Promise<QmdSearchResult[]> {
  const { maxResults = 10, collection, folder } = options;
  // With a folder filter, fetch more so filtering still fills maxResults.
  const fetchN = folder ? Math.min(maxResults * 5, 200) : maxResults;
  const collectionName = collection || getCollectionName();

  const args = ["vsearch", query, "-c", collectionName, "-n", String(fetchN), "--json"];

  const output = await runQmd(args);
  
  if (!output || output.trim() === "No results found.") {
    return [];
  }

  try {
    let results: QmdSearchResult[] = JSON.parse(output);
    
    if (folder) results = results.filter((r) => inFolder(r.file, folder));
    return results.slice(0, maxResults);
  } catch {
    return [];
  }
}

/**
 * Run QMD hybrid query (BM25 + reranking)
 */
export async function qmdHybridQuery(
  query: string,
  options: QmdSearchOptions = {}
): Promise<QmdSearchResult[]> {
  const { maxResults = 10, collection, folder } = options;
  // With a folder filter, fetch more so filtering still fills maxResults.
  const fetchN = folder ? Math.min(maxResults * 5, 200) : maxResults;
  const collectionName = collection || getCollectionName();

  const args = ["query", query, "-c", collectionName, "-n", String(fetchN), "--json"];

  const output = await runQmd(args);
  
  if (!output || output.trim() === "No results found.") {
    return [];
  }

  try {
    let results: QmdSearchResult[] = JSON.parse(output);
    
    if (folder) results = results.filter((r) => inFolder(r.file, folder));
    return results.slice(0, maxResults);
  } catch {
    return [];
  }
}

/**
 * Get collection status.
 *
 * `qmd collection list` stopped printing an "Embeddings:" line, so parsing it
 * always reported hasEmbeddings=false even when vector search worked. The
 * vector count now comes from `qmd status` ("Vectors: N embedded"). That count
 * is for the whole index; qmd doesn't break it down per collection.
 */
export async function qmdStatus(): Promise<{
  collection: string;
  files: number;
  vectors: number;
  hasEmbeddings: boolean;
}> {
  const collectionName = getCollectionName();
  const output = await runQmd(["collection", "list"]);

  let files = 0;
  let inCollection = false;
  for (const line of output.split("\n")) {
    if (line.includes(`${collectionName} (`)) inCollection = true;
    if (inCollection && line.includes("Files:")) {
      const match = line.match(/Files:\s+(\d+)/);
      if (match) files = parseInt(match[1], 10);
    }
  }

  const vectors = parseVectorCount(await runQmd(["status"]));
  return { collection: collectionName, files, vectors, hasEmbeddings: vectors > 0 };
}

/** Parse "Vectors:  2635 embedded" out of `qmd status` output; 0 if absent. */
export function parseVectorCount(statusOutput: string): number {
  const match = statusOutput.match(/Vectors:\s+(\d+)\s+embedded/);
  return match ? parseInt(match[1], 10) : 0;
}

/**
 * Update the QMD index
 */
export async function qmdUpdateIndex(): Promise<string> {
  const output = await runQmd(["update"]);
  return output;
}

/**
 * Run QMD CLI command and return stdout
 */
async function runQmd(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(getQmdBin(), args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        // Disable CUDA to prevent node-llama-cpp from trying to build with CUDA
        // on systems without proper CUDA toolkit (like Raspberry Pi with gstreamer-cuda libs)
        NODE_LLAMA_CPP_SKIP_CUDA: "true",
        GGML_CUDA: "0",
      },
    });

    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (data) => {
      stdout += data.toString();
    });

    proc.stderr.on("data", (data) => {
      stderr += data.toString();
    });

    proc.on("error", (err) => {
      reject(new Error(`Failed to run qmd: ${err.message}`));
    });

    proc.on("exit", (code) => {
      if (code === 0) {
        resolve(stdout);
      } else {
        // Some commands return non-zero for "no results" - handle gracefully
        if (stdout.includes("No results found")) {
          resolve(stdout);
        } else {
          reject(new Error(`qmd exited with code ${code}: ${stderr || stdout}`));
        }
      }
    });
  });
}
