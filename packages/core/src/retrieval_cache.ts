import fs from "node:fs";
import path from "node:path";
import { canonicalContentDigest } from "./canonical_digest";
import { normalizeChangedFiles } from "./changes";
import { claimBodyDigest } from "./claim_sections";
import { loadConfig } from "./config";
import { assertGlobalDatabaseProvenance, resolveConfiguredDatabaseLocation } from "./database";
import { resolveConfiguredPath, toPosix } from "./files";
import { repositoryObjectIdLength } from "./git";
import { canonicalRepositoryRoot } from "./registry";
import { openSqliteDatabase, type SqliteDatabase } from "./sqlite";
import type { ContextOutputClaim, ContextOutputData, ContextOutputEdge, ContextOutputErrorCode } from "./context_output_types";
import type { LoadedConfig } from "./types";
import { checkClaimReference, checkRepoReference, isRetiredClaimStatus, isValidLastVerifiedCommit, VALIDATION_REVISION, type ClaimReferenceState } from "./validator";

export class RetrievalV2Error extends Error {
  constructor(readonly code: ContextOutputErrorCode, message: string) { super(message); }
}
export interface CachedClaim extends ContextOutputClaim { memoryPath: string; relatedFiles: string[]; verification: string[] }
export interface RetrievalCache {
  loaded: LoadedConfig;
  claims: CachedClaim[];
  edges: ContextOutputEdge[];
  indexes: Array<{ watched_files?: string[]; claim_globs?: string[] }>;
  terms: Array<{ claim_id: string; field: string; section_ordinal: number; token: string }>;
}

export async function readRetrievalCache(cwd?: string): Promise<RetrievalCache> {
  const loaded = loadConfig({ cwd });
  const location = resolveConfiguredDatabaseLocation({ loaded });
  if (!fs.existsSync(location.path)) throw new RetrievalV2Error("CACHE_MISSING", "Run agent-memory compile in this checkout first.");
  const database = await openSqliteDatabase(location.path, { readonly: true });
  try {
    let metadata: Map<string, string>;
    try { metadata = new Map(database.all<{ key: string; value: string }>("SELECT key, value FROM compile_metadata").map(row => [row.key, row.value])); }
    catch { throw new RetrievalV2Error("CACHE_SCHEMA_UNSUPPORTED", "Unrecognized cache. Run agent-memory compile."); }
    if (metadata.get("schema_version") !== "2") throw new RetrievalV2Error("CACHE_SCHEMA_UNSUPPORTED", "Schema 2 is required. Run agent-memory compile; rollback requires recompilation with the prior package.");
    try { assertGlobalDatabaseProvenance(database, location, loaded); }
    catch { throw new RetrievalV2Error("CACHE_STALE", "Cache provenance differs from this checkout. Run agent-memory compile."); }
    if (metadata.get("validation_revision") !== VALIDATION_REVISION) throw new RetrievalV2Error("CACHE_STALE", "Cache was not compiled with the current validation rules. Run agent-memory compile.");
    if (canonicalRepositoryRoot(loaded.repo.root) !== metadata.get("repo_root") || metadata.get("canonical_content_hash") !== canonicalContentDigest(loaded)) throw new RetrievalV2Error("CACHE_STALE", "Canonical memory or checkout changed. Run agent-memory compile.");
    // Recheck checkout-dependent rules even when canonical content is unchanged.
    const claims = hydrateClaims(database, loaded);
    const edges = database.all<ContextOutputEdge>(`SELECT source_claim_id AS sourceClaimId, target_claim_id AS targetClaimId, relation, origin, strength FROM claim_relations WHERE origin IN ('explicit', 'inferred') ORDER BY strength DESC, source_claim_id, target_claim_id, relation, origin`);
    const indexes: RetrievalCache["indexes"] = database.all<{ metadata_json: string }>("SELECT metadata_json FROM indexes ORDER BY id").map(row => JSON.parse(row.metadata_json));
    checkWatchedPaths(database, loaded.repo.root, indexes);
    const terms = database.all<RetrievalCache["terms"][number]>("SELECT claim_id, field, section_ordinal, token FROM claim_terms ORDER BY token, claim_id, field, section_ordinal");
    if (metadata.get("canonical_content_hash") !== canonicalContentDigest(loaded)) throw new RetrievalV2Error("CACHE_STALE", "Canonical memory changed while retrieving. Retry after compiling.");
    return { loaded, claims, edges, indexes, terms };
  } finally { database.close(); }
}

// These references need containment even when absent. Only claims use claim_sources.
function checkWatchedPaths(database: SqliteDatabase, repoRoot: string, indexes: RetrievalCache["indexes"]): void {
  const checked = new Set<string>();
  const check = (files: string[], field: string) => {
    for (const file of files) {
      if (checked.has(file)) continue;
      if (checkRepoReference(repoRoot, file) === "outside_repo") {
        throw new RetrievalV2Error("VALIDATION_FAILED", `${field} references a path outside the repository: ${file}. Run agent-memory validate.`);
      }
      checked.add(file);
    }
  };
  for (const index of indexes) check(index.watched_files ?? [], "index.watched_files");
  for (const row of database.all<{ metadata_json: string }>("SELECT metadata_json FROM plan_stages ORDER BY plan_id, sequence")) {
    check(JSON.parse(row.metadata_json).source_files ?? [], "plan.stage.source_files");
  }
}

function hydrateClaims(database: SqliteDatabase, loaded: LoadedConfig): CachedClaim[] {
  const memoryRoot = resolveConfiguredPath(loaded.repo.root, loaded.config.memory_root);
  const objectIdLength = repositoryObjectIdLength(loaded.repo.root);
  const records = database.all<{ id: string; title: string; claim: string; system: string; status: string; source_path: string; metadata_json: string; body: string; body_sha256: string }>("SELECT c.*, b.body, b.body_sha256 FROM claims c JOIN claim_bodies b ON b.claim_id = c.id ORDER BY c.id");
  if (records.length !== database.get<{ count: number }>("SELECT count(*) AS count FROM claims")?.count) throw new RetrievalV2Error("CACHE_STALE", "Cache is missing claim bodies. Recompile.");
  // Many claims share files. Check each normalized path once per read.
  const states = new Map<string, ClaimReferenceState>();
  const referenceState = (file: string) => {
    let state = states.get(file);
    if (state === undefined) {
      state = checkClaimReference(loaded.repo.root, file, loaded.config.claim_sources);
      states.set(file, state);
    }
    return state;
  };
  return records.map(row => {
    if (claimBodyDigest(row.body) !== row.body_sha256) throw new RetrievalV2Error("CACHE_STALE", "Cached body digest differs. Recompile.");
    const metadata = JSON.parse(row.metadata_json) as Record<string, ContextOutputData>;
    if (!isValidLastVerifiedCommit(metadata.last_verified_commit, objectIdLength)) {
      throw new RetrievalV2Error("VALIDATION_FAILED", `Claim ${row.id} has an invalid last_verified_commit for this checkout's Git object format. Run agent-memory validate.`);
    }
    const strings = (key: string) => Array.isArray(metadata[key]) ? metadata[key].filter((value): value is string => typeof value === "string") : [];
    const retired = isRetiredClaimStatus(row.status);
    let sourceMissing = false;
    const checkedFiles = (key: string) => {
      const paths = normalizeChangedFiles(strings(key).map(file => file.replaceAll("\\", "/")), loaded.repo.root);
      return paths.filter(file => {
        const state = referenceState(file);
        // Keep the original history in metadata, but only suggest safe, present retired paths.
        if (retired) return state === "present";
        if (state === "outside_repo") throw new RetrievalV2Error("VALIDATION_FAILED", `Claim ${row.id} references a file that now resolves outside the repository. Run agent-memory validate.`);
        if (state === "policy_denied") throw new RetrievalV2Error("VALIDATION_FAILED", `Claim ${row.id} references a file that claim_sources no longer allows. Run agent-memory validate.`);
        if (state === "missing") sourceMissing = true;
        return true;
      });
    };
    const files = checkedFiles("source_files");
    const relatedFiles = checkedFiles("related_files");
    return {
      id: row.id, title: row.title, claim: row.claim, system: row.system, status: row.status,
      sourcePath: toPosix(path.relative(loaded.repo.root, path.join(memoryRoot, row.source_path))), memoryPath: row.source_path,
      body: row.body, bodySha256: row.body_sha256, cacheFreshness: sourceMissing ? "source_missing" : "current", metadata, tags: strings("tags"),
      associations: { files, symbols: strings("symbols"), routes: strings("routes") },
      relatedFiles, verification: strings("verification"),
      sections: database.all("SELECT heading, occurrence, start_line AS startLine, text FROM claim_sections WHERE claim_id = ? ORDER BY ordinal", [row.id])
    };
  });
}
