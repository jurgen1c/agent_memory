import fs from "node:fs";
import { normalizeChangedFiles, readGitDiffFiles } from "./changes";
import { loadConfig } from "./config";
import { assertGlobalDatabaseProvenance, missingDatabaseGuidance, resolveConfiguredDatabaseLocation } from "./database";
import { NotFoundError } from "./errors";
import { pathMatchesPattern } from "./files";
import { resolvePlanStageContext, type PlanRunStageDetail } from "./plans";
import { selectProfileTraits, type DroppedProfileTrait, type ProfileMatchDiagnostics, type ProfileTraitMatch } from "./profiles";
import { getRecipe, searchRecipeMatches, type Recipe, type RecipeMatch, type RecipeMatchReason } from "./recipes";
import { openSqliteDatabase, type SqliteDatabase } from "./sqlite";
import type { AgentMemoryConfig } from "./types";
import { presentClaimProvenance, type ClaimProvenance } from "./claim_provenance";
import { toFtsPrefixQuery } from "./fts_query";

export type ContextBudget = "small" | "medium" | "full";

export interface BuildContextOptions {
  cwd?: string;
  task?: string;
  changedFiles?: string[];
  gitDiff?: boolean;
  budget?: ContextBudget;
  depth?: number;
  includeInferred?: boolean;
  recipeIds?: string[];
  planId?: string;
  stageId?: string;
  profileAlias?: string;
  profileTraitIds?: string[];
}

export interface AgentContext {
  databasePath: string;
  task?: string;
  changedFiles: string[];
  budget: ContextBudget;
  depth: number;
  criticalRules: ContextClaim[];
  matchedClaims: ContextClaim[];
  /** True when at least one returned claim is present only as baseline context. */
  baselineFallback: boolean;
  baselineClaimIds: string[];
  relatedClaims: ContextRelatedClaim[];
  planStage?: ContextPlanStage;
  relevantFiles: string[];
  recipes: ContextRecipe[];
  matchedRecipes: ContextRecipeMatch[];
  profileTraits: ContextProfileTrait[];
  droppedProfileTraits: DroppedProfileTrait[];
  profileDiagnostics: ProfileMatchDiagnostics;
  verificationSteps: string[];
  warnings: string[];
}

export interface ContextPlanStage {
  planId: string;
  id: string;
  title: string;
  goal: string;
  status: string;
  claimRefs: string[];
  recipeRefs: string[];
  profileTraits: string[];
  sourceFiles: string[];
  verification: string[];
  doneWhen: string[];
  memoryUpdates: string[];
}

export interface ContextClaim {
  id: string;
  type: string;
  system: string;
  status: string;
  confidence: string;
  severity: string;
  title: string;
  claim: string;
  sourcePath: string;
  files: Array<{ path: string; relation: string }>;
  tags: string[];
  verification: string[];
  /** Present only when the claim records who decided, when, or evidence outside code. */
  provenance?: ClaimProvenance;
}

export interface ContextRelatedClaim {
  relation: {
    sourceClaimId: string;
    targetClaimId: string;
    relation: string;
    reason?: string;
    strength: number;
    origin: string;
  };
  claim: ContextClaim;
}

export interface ContextRecipe {
  id: string;
  system: string;
  title: string;
  status: string;
  requiredClaims: string[];
  optionalClaims: string[];
  relevantFiles: string[];
  intentTriggers: string[];
  steps: string[];
  verification: string[];
  memoryUpdates: string[];
}

export interface ContextRecipeMatch extends ContextRecipe {
  score: number;
  reasons: RecipeMatchReason[];
}

export interface ContextProfileTrait {
  id: string;
  title: string;
  status: string;
  category: string;
  priority: string;
  sourcePath: string;
  snippet: string;
  score: number;
  reasons: ProfileTraitMatch["reasons"];
}

interface OpenDatabase {
  database: SqliteDatabase;
  databasePath: string;
  repoRoot: string;
  contextDefaults: AgentMemoryConfig["context"];
}

const ACTIVE_STATUSES = ["current", "proposed", "needs_review", "experimental", "needs_verification"];
const DIRECT_MATCH_STATUSES = [...ACTIVE_STATUSES, "stale", "deprecated"];
const BUDGET_LIMITS: Record<ContextBudget, { matched: number; related: number; recipes: number; profiles: number }> = {
  small: { matched: 3, related: 2, recipes: 2, profiles: 2 },
  medium: { matched: 8, related: 8, recipes: 5, profiles: 5 },
  full: { matched: 25, related: 25, recipes: 20, profiles: 10 }
};

export async function buildContext(options: BuildContextOptions): Promise<AgentContext> {
  const opened = await openConfiguredDatabase(options.cwd);
  const budget = options.budget ?? opened.contextDefaults.default_budget;
  const depth = options.depth ?? opened.contextDefaults.default_depth;
  const includeInferred = options.includeInferred ?? opened.contextDefaults.include_inferred_edges_by_default;
  const changedFiles = normalizeChangedFiles(options.changedFiles ?? [], opened.repoRoot);

  if (options.gitDiff) {
    changedFiles.push(...normalizeChangedFiles(readGitDiffFiles(opened.repoRoot), opened.repoRoot));
  }

  try {
    const planContext = options.planId ? await resolvePlanStageContext({ cwd: options.cwd, planId: options.planId, stageId: options.stageId }) : undefined;
    if (planContext) {
      changedFiles.push(...normalizeChangedFiles(planContext.stage.sourceFiles, opened.repoRoot));
    }

    const uniqueChangedFiles = Array.from(new Set(changedFiles));
    const explicitRecipeIds = Array.from(new Set([...(options.recipeIds ?? []), ...(planContext?.stage.recipeRefs ?? [])]));
    const explicitProfileTraitIds = Array.from(new Set([...(options.profileTraitIds ?? []), ...(planContext?.stage.profileTraits ?? [])]));
    const limits = BUDGET_LIMITS[budget];
    const recipeLimit = Math.min(opened.contextDefaults.recipe_match_limit, limits.recipes);
    const ranked = rankClaims(opened.database, {
      task: options.task,
      changedFiles: uniqueChangedFiles,
      limit: limits.matched,
      allowFallback: Boolean(options.task || uniqueChangedFiles.length > 0)
    });
    const initialMatched = ranked.claims;
    // Baseline claims did not match the task, so they must not pull in recipes as if they had.
    const recipeMatches = searchRecipeMatches(opened.database, {
      query: options.task,
      changedFiles: uniqueChangedFiles,
      claimIds: ranked.fallback ? [] : initialMatched.map((claim) => claim.id),
      recipeIds: explicitRecipeIds,
      includeInactive: explicitRecipeIds.length > 0,
      limit: recipeLimit
    });
    // A claim a matched recipe or the plan stage asks for is part of the task even when
    // it is also a baseline claim. Only the rest of the baseline is treated as baseline.
    const requestedIds = new Set([
      ...recipeMatches.flatMap((match) => match.recipe.requiredClaims),
      ...(planContext?.stage.claimRefs ?? [])
    ]);
    const fallbackIds = new Set(ranked.fallback ? initialMatched.map((claim) => claim.id).filter((id) => !requestedIds.has(id)) : []);
    // Baseline claims fill only the slots required claims leave free.
    const withRequired = ranked.fallback
      ? uniqueClaims([...expandRecipeRequiredClaims(opened.database, [], recipeMatches, limits.matched), ...initialMatched]).slice(0, limits.matched)
      : expandRecipeRequiredClaims(opened.database, initialMatched, recipeMatches, limits.matched);
    const matched = expandExplicitClaims(opened.database, withRequired, planContext?.stage.claimRefs ?? []);
    // Baseline claims are shown, but they did not match the task, so they do not pull in
    // critical rules, related claims, relevant files or verification steps.
    const taskClaims = matched.filter((claim) => !fallbackIds.has(claim.id));
    const criticalRules = criticalRulesForClaims(opened.database, taskClaims).slice(0, limits.matched);
    const related = relatedClaims(opened.database, taskClaims, depth, includeInferred).slice(0, limits.related);
    const matchedRecipes = mergeRecipeMatches(
      opened.database,
      recipeMatches,
      relatedRecipes(opened.database, taskClaims, uniqueChangedFiles),
      recipeLimit,
      opened.contextDefaults.include_recipe_diagnostics
    );
    const relatedContext = related.map((item) => item.claim);
    const allClaims = uniqueClaims([...criticalRules, ...matched, ...relatedContext]);
    const taskContextClaims = uniqueClaims([...criticalRules, ...taskClaims, ...relatedContext]);
    // Budgeting can drop fallback candidates, and graph expansion can make a
    // baseline claim relevant even when it did not match the task directly.
    const taskContextIds = new Set(taskContextClaims.map((claim) => claim.id));
    const baselineClaimIds = matched.map((claim) => claim.id).filter((id) => !taskContextIds.has(id));
    const profileResult = opened.contextDefaults.include_profile_traits
      ? selectProfileTraits(opened.database, {
          task: options.task,
          changedFiles: uniqueChangedFiles,
          systems: Array.from(new Set(taskContextClaims.map((claim) => claim.system))),
          recipeIds: matchedRecipes.map((recipe) => recipe.id),
          planId: planContext?.planId ?? options.planId,
          stageId: planContext?.stage.id ?? options.stageId,
          claimTypes: Array.from(new Set(taskContextClaims.map((claim) => claim.type))),
          profileAlias: options.profileAlias,
          traitIds: explicitProfileTraitIds,
          limit: Math.min(opened.contextDefaults.profile_trait_limit, limits.profiles),
          strictExplicit: true,
          includeInactive: explicitProfileTraitIds.length > 0
        })
      : emptyProfileResult();
    const profileDiagnosticWarnings = opened.contextDefaults.include_profile_diagnostics ? profileResult.diagnostics.warnings : [];
    const warnings = [
      ...(planContext?.warnings ?? []),
      ...warningLines(allClaims),
      ...recipeWarningLines(opened.database, matchedRecipes),
      ...planStageWarningLines(opened.database, planContext?.stage),
      ...profileDiagnosticWarnings
    ];

    return {
      databasePath: opened.databasePath,
      task: options.task,
      changedFiles: uniqueChangedFiles,
      budget,
      depth,
      criticalRules,
      matchedClaims: matched,
      baselineFallback: baselineClaimIds.length > 0,
      baselineClaimIds,
      relatedClaims: related,
      planStage: planContext ? toContextPlanStage(planContext.planId, planContext.stage) : undefined,
      relevantFiles: collectRelevantFiles(taskContextClaims, matchedRecipes, uniqueChangedFiles),
      recipes: matchedRecipes.map(toPlainContextRecipe),
      matchedRecipes,
      profileTraits: profileResult.traits.map(toContextProfileTrait),
      droppedProfileTraits: opened.contextDefaults.include_profile_diagnostics ? profileResult.droppedTraits : [],
      profileDiagnostics: opened.contextDefaults.include_profile_diagnostics ? profileResult.diagnostics : { intents: [], warnings: [] },
      verificationSteps: collectVerificationSteps(taskContextClaims, matchedRecipes, planContext?.stage),
      warnings
    };
  } finally {
    opened.database.close();
  }
}

function emptyProfileResult(): ReturnType<typeof selectProfileTraits> {
  return {
    traits: [],
    droppedTraits: [],
    diagnostics: {
      intents: [],
      warnings: []
    }
  };
}

function uniqueClaims(claims: ContextClaim[]): ContextClaim[] {
  return Array.from(new Map(claims.map((claim) => [claim.id, claim])).values());
}

function expandExplicitClaims(database: SqliteDatabase, claims: ContextClaim[], claimIds: string[]): ContextClaim[] {
  const claimsById = new Map(claims.map((claim) => [claim.id, claim]));

  for (const claimId of claimIds) {
    if (claimsById.has(claimId)) {
      continue;
    }

    const claim = hydrateClaim(database, claimId);

    if (claim) {
      claimsById.set(claim.id, claim);
    }
  }

  return Array.from(claimsById.values());
}

async function openConfiguredDatabase(cwd?: string): Promise<OpenDatabase> {
  const loaded = loadConfig({ cwd });
  const databaseLocation = resolveConfiguredDatabaseLocation({ loaded });
  const databasePath = databaseLocation.path;

  if (!fs.existsSync(databasePath)) {
    throw new NotFoundError(`Compiled memory database not found at ${databasePath}`, {
      details: [missingDatabaseGuidance(databaseLocation)]
    });
  }

  const database = await openSqliteDatabase(databasePath, { readonly: true });

  try {
    assertGlobalDatabaseProvenance(database, databaseLocation, loaded);
  } catch (error) {
    database.close();
    throw error;
  }

  return {
    database,
    databasePath,
    repoRoot: loaded.repo.root,
    contextDefaults: loaded.config.context
  };
}

function rankClaims(
  database: SqliteDatabase,
  options: { task?: string; changedFiles: string[]; limit: number; allowFallback?: boolean }
): { claims: ContextClaim[]; fallback: boolean } {
  const scores = new Map<string, number>();

  if (options.task?.trim()) {
    for (const row of searchClaims(database, options.task, options.limit)) {
      scores.set(row.id, Math.max(scores.get(row.id) ?? 0, row.score));
    }
  }

  if (options.changedFiles.length > 0) {
    for (const row of fileClaims(database, options.changedFiles)) {
      scores.set(row.id, (scores.get(row.id) ?? 0) + 10);
    }
  }

  const fallback = scores.size === 0 && options.allowFallback !== false;

  const ids = fallback
    ? database.all<{ id: string }>(
        `SELECT id FROM claims WHERE status IN (${ACTIVE_STATUSES.map(() => "?").join(",")})
         ORDER BY severity = 'critical' DESC, severity = 'important' DESC, severity = 'normal' DESC, id LIMIT ?`,
        [...ACTIVE_STATUSES, options.limit]
      ).map((row) => row.id)
    : Array.from(scores.entries())
        .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .slice(0, options.limit)
        .map(([id]) => id);

  const claims = ids
    .map((id) => hydrateClaim(database, id))
    .filter((claim): claim is ContextClaim => claim !== null);

  return { claims, fallback: fallback && claims.length > 0 };
}

function searchClaims(database: SqliteDatabase, task: string, limit: number): Array<{ id: string; score: number }> {
  const query = toFtsPrefixQuery(task, "OR");

  if (query === '""') {
    return [];
  }

  return database
    .all<{ id: string; rank_score: number }>(
      `SELECT c.id, bm25(claims_fts) AS rank_score
       FROM claims_fts
       JOIN claims c ON c.id = claims_fts.id
       WHERE claims_fts MATCH ?
         AND c.status IN (${DIRECT_MATCH_STATUSES.map(() => "?").join(",")})
       ORDER BY rank_score ASC
       LIMIT ?`,
      [query, ...DIRECT_MATCH_STATUSES, limit]
    )
    .map((row) => ({ id: row.id, score: scoreFromRank(row.rank_score) }));
}

function fileClaims(database: SqliteDatabase, changedFiles: string[]): Array<{ id: string }> {
  const claimIds = new Set<string>();

  for (const changedFile of changedFiles) {
    for (const row of database.all<{ claim_id: string }>("SELECT claim_id FROM claim_files WHERE path = ?", [changedFile])) {
      claimIds.add(row.claim_id);
    }
  }

  const indexes = database.all<{ metadata_json: string }>("SELECT metadata_json FROM indexes");

  for (const index of indexes) {
    const metadata = parseJson(index.metadata_json);
    const watchedFiles = readStringArray(metadata, "watched_files");
    const claimGlobs = readStringArray(metadata, "claim_globs");

    if (!changedFiles.some((file) => watchedFiles.some((pattern) => pathMatchesPattern(pattern, file)))) {
      continue;
    }

    for (const glob of claimGlobs) {
      for (const claim of database.all<{ id: string; source_path: string }>("SELECT id, source_path FROM claims")) {
        if (pathMatchesPattern(glob, claim.source_path)) {
          claimIds.add(claim.id);
        }
      }
    }
  }

  return Array.from(claimIds).map((id) => ({ id }));
}

function criticalRulesForClaims(database: SqliteDatabase, claims: ContextClaim[]): ContextClaim[] {
  const systems = Array.from(new Set(claims.map((claim) => claim.system)));
  const critical = new Map<string, ContextClaim>();

  for (const system of systems) {
    for (const row of database.all<{ id: string }>(
      "SELECT id FROM claims WHERE system = ? AND severity = 'critical' AND status IN ('current', 'proposed', 'needs_review') ORDER BY type = 'rule' DESC, type = 'constraint' DESC, id",
      [system]
    )) {
      const claim = hydrateClaim(database, row.id);

      if (claim) {
        critical.set(claim.id, claim);
      }
    }
  }

  return Array.from(critical.values());
}

const RELATION_RANK: Record<string, number> = { requires: 0, constrains: 1, conflicts_with: 2 };

function relationRank(relation: RelationRow): number {
  return RELATION_RANK[relation.relation] ?? 3;
}

function relatedClaims(database: SqliteDatabase, seeds: ContextClaim[], depth: number, includeInferred: boolean): ContextRelatedClaim[] {
  const maxDepth = Math.max(0, depth);
  const seen = new Set(seeds.map((claim) => claim.id));
  const emitted = new Set<string>();
  const usedRelations = new Set<string>();
  const related: ContextRelatedClaim[] = [];
  let frontier = seeds.map((claim) => claim.id);

  // Walk one depth at a time. Every edge found at a depth competes before any claim is
  // emitted, so a claim is listed under its strongest relation no matter which seed
  // reached it first. Each claim is listed at most once, and an edge between two
  // seeds is listed once.
  for (let level = 0; level < maxDepth && frontier.length > 0; level += 1) {
    // Ties keep discovery order, so an edge between two seeds lists the later seed
    // under the earlier, higher-ranked one.
    const candidates: Array<{ relatedId: string; relation: RelationRow }> = [];

    for (const currentId of frontier) {
      const relationRows = database.all<RelationRow>(
        `SELECT source_claim_id, target_claim_id, relation, reason, strength, origin
         FROM claim_relations
         WHERE (source_claim_id = ? OR target_claim_id = ?)
           ${includeInferred ? "" : "AND origin != 'inferred'"}`,
        [currentId, currentId]
      );

      for (const relation of relationRows) {
        const relatedId = relation.source_claim_id === currentId ? relation.target_claim_id : relation.source_claim_id;

        if (emitted.has(relatedId)) {
          continue;
        }

        candidates.push({ relatedId, relation });
      }
    }

    const nextFrontier: string[] = [];
    // Compete edge by edge so a consumed relation cannot promote a weaker one.
    candidates.sort((left, right) => compareRelations(left.relation, right.relation));

    for (const { relatedId, relation } of candidates) {
      const relationKey = relationKeyOf(relation);
      if (emitted.has(relatedId) || usedRelations.has(relationKey)) {
        continue;
      }

      const claim = hydrateClaim(database, relatedId);

      if (!claim) {
        continue;
      }

      usedRelations.add(relationKey);
      emitted.add(relatedId);

      if (!seen.has(relatedId)) {
        seen.add(relatedId);
        nextFrontier.push(relatedId);
      }

      related.push({
        relation: {
          sourceClaimId: relation.source_claim_id,
          targetClaimId: relation.target_claim_id,
          relation: relation.relation,
          reason: relation.reason ?? undefined,
          strength: relation.strength,
          origin: relation.origin
        },
        claim
      });
    }

    frontier = nextFrontier;
  }

  return related;
}

function relationKeyOf(relation: RelationRow): string {
  return `${relation.source_claim_id}\0${relation.target_claim_id}\0${relation.relation}\0${relation.origin}`;
}

function compareRelations(left: RelationRow, right: RelationRow): number {
  return relationRank(left) - relationRank(right) || right.strength - left.strength;
}

function relatedRecipes(database: SqliteDatabase, claims: ContextClaim[], changedFiles: string[]): ContextRecipe[] {
  const recipeIds = new Set<string>();

  for (const claim of claims) {
    for (const row of database.all<{ recipe_id: string }>("SELECT recipe_id FROM recipe_claims WHERE claim_id = ?", [claim.id])) {
      recipeIds.add(row.recipe_id);
    }
  }

  for (const recipe of database.all<{ id: string; metadata_json: string }>("SELECT id, metadata_json FROM recipes")) {
    const metadata = parseJson(recipe.metadata_json);
    const relevantFiles = readStringArray(metadata, "relevant_files");

    if (changedFiles.some((file) => relevantFiles.some((pattern) => pathMatchesPattern(pattern, file)))) {
      recipeIds.add(recipe.id);
    }
  }

  return Array.from(recipeIds)
    .map((id) => hydrateRecipe(database, id))
    .filter((recipe): recipe is ContextRecipe => recipe !== null)
    .sort((left, right) => left.id.localeCompare(right.id));
}

function expandRecipeRequiredClaims(database: SqliteDatabase, claims: ContextClaim[], recipes: RecipeMatch[], limit: number): ContextClaim[] {
  const claimsById = new Map(claims.map((claim) => [claim.id, claim]));

  for (const match of recipes) {
    for (const claimId of match.recipe.requiredClaims) {
      if (claimsById.has(claimId)) {
        continue;
      }

      const claim = hydrateClaim(database, claimId);

      if (claim) {
        claimsById.set(claim.id, claim);
      }
    }
  }

  return Array.from(claimsById.values()).slice(0, limit);
}

function mergeRecipeMatches(database: SqliteDatabase, matches: RecipeMatch[], related: ContextRecipe[], limit: number, includeDiagnostics: boolean): ContextRecipeMatch[] {
  const byId = new Map<string, ContextRecipeMatch>();

  for (const match of matches) {
    byId.set(match.recipe.id, {
      ...toContextRecipe(match.recipe),
      score: match.score,
      reasons: includeDiagnostics ? match.reasons : []
    });
  }

  for (const recipe of related) {
    if (byId.has(recipe.id)) {
      continue;
    }

    const hydrated = getRecipe(database, recipe.id);
    byId.set(recipe.id, {
      ...(hydrated ? toContextRecipe(hydrated) : recipe),
      score: 1,
      reasons: includeDiagnostics ? [{ code: "required_claim_already_matched", detail: "related matched claim" }] : []
    });
  }

  return Array.from(byId.values())
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
    .slice(0, limit);
}

function hydrateClaim(database: SqliteDatabase, id: string): ContextClaim | null {
  const row = database.get<ClaimRow>("SELECT * FROM claims WHERE id = ?", [id]);

  if (!row) {
    return null;
  }

  const metadata = parseJson(row.metadata_json);
  const provenance = presentClaimProvenance(metadata);

  return {
    id: row.id,
    type: row.type,
    system: row.system,
    status: row.status,
    confidence: row.confidence,
    severity: row.severity,
    title: row.title,
    claim: row.claim,
    sourcePath: row.source_path,
    files: database.all("SELECT path, relation FROM claim_files WHERE claim_id = ? ORDER BY relation, path", [id]),
    tags: database.all<{ tag: string }>("SELECT tag FROM claim_tags WHERE claim_id = ? ORDER BY tag", [id]).map((item) => item.tag),
    verification: readStringArray(metadata, "verification"),
    ...(provenance ? { provenance } : {})
  };
}

function hydrateRecipe(database: SqliteDatabase, id: string): ContextRecipe | null {
  const row = database.get<RecipeRow>("SELECT * FROM recipes WHERE id = ?", [id]);

  if (!row) {
    return null;
  }

  const metadata = parseJson(row.metadata_json);

  return {
    id: row.id,
    system: row.system,
    title: row.title,
    status: row.status,
    requiredClaims: readStringArray(metadata, "required_claims"),
    optionalClaims: readStringArray(metadata, "optional_claims"),
    relevantFiles: readStringArray(metadata, "relevant_files"),
    intentTriggers: readStringArray(metadata, "intent_triggers"),
    steps: readStringArray(metadata, "steps"),
    verification: readStringArray(metadata, "verification"),
    memoryUpdates: readStringArray(metadata, "memory_updates")
  };
}

function toContextRecipe(recipe: Recipe): ContextRecipe {
  return {
    id: recipe.id,
    system: recipe.system,
    title: recipe.title,
    status: recipe.status,
    requiredClaims: recipe.requiredClaims,
    optionalClaims: recipe.optionalClaims,
    relevantFiles: recipe.relevantFiles,
    intentTriggers: recipe.intentTriggers,
    steps: recipe.steps,
    verification: recipe.verification,
    memoryUpdates: recipe.memoryUpdates
  };
}

function toPlainContextRecipe(recipe: ContextRecipe): ContextRecipe {
  return {
    id: recipe.id,
    system: recipe.system,
    title: recipe.title,
    status: recipe.status,
    requiredClaims: recipe.requiredClaims,
    optionalClaims: recipe.optionalClaims,
    relevantFiles: recipe.relevantFiles,
    intentTriggers: recipe.intentTriggers,
    steps: recipe.steps,
    verification: recipe.verification,
    memoryUpdates: recipe.memoryUpdates
  };
}

function collectRelevantFiles(claims: ContextClaim[], recipes: ContextRecipe[], changedFiles: string[]): string[] {
  const files = new Set(changedFiles);

  for (const claim of claims) {
    for (const file of claim.files) {
      files.add(file.path);
    }
  }

  for (const recipe of recipes) {
    for (const file of recipe.relevantFiles) {
      files.add(file);
    }
  }

  return Array.from(files).sort();
}

/**
 * Plan stage and current recipe suggestions come first, followed by claim checks.
 * Ignore prose wrappers but preserve whitespace within command arguments.
 */
function collectVerificationSteps(claims: ContextClaim[], recipes: ContextRecipe[], planStage?: PlanRunStageDetail): string[] {
  const steps = new Map<string, string>();
  const add = (step: string) => {
    const key = normalizeVerificationStep(step);

    if (key && !steps.has(key)) {
      steps.set(key, step);
    }
  };

  planStage?.verification.forEach(add);
  for (const recipe of recipes) {
    if (recipe.status === "current") recipe.verification.forEach(add);
  }
  claims.forEach((claim) => claim.verification.forEach(add));

  return Array.from(steps.values());
}

function normalizeVerificationStep(step: string): string {
  const trimmed = step.trim();
  return /^run\s+/i.test(trimmed) ? trimmed.replace(/^run\s+/i, "").replace(/(\S)\.$/, "$1") : trimmed;
}

function toContextPlanStage(planId: string, stage: PlanRunStageDetail): ContextPlanStage {
  return {
    planId,
    id: stage.id,
    title: stage.title,
    goal: stage.goal,
    status: stage.status,
    claimRefs: stage.claimRefs,
    recipeRefs: stage.recipeRefs,
    profileTraits: stage.profileTraits,
    sourceFiles: stage.sourceFiles,
    verification: stage.verification,
    doneWhen: stage.doneWhen,
    memoryUpdates: stage.memoryUpdates
  };
}

function toContextProfileTrait(match: ProfileTraitMatch): ContextProfileTrait {
  return {
    id: match.trait.id,
    title: match.trait.title,
    status: match.trait.status,
    category: match.trait.category,
    priority: match.trait.priority,
    sourcePath: match.trait.sourcePath,
    snippet: match.trait.snippet,
    score: match.score,
    reasons: match.reasons
  };
}

function warningLines(claims: ContextClaim[]): string[] {
  return claims
    .filter((claim) => ["stale", "deprecated", "rejected", "needs_verification", "proposed", "needs_review"].includes(claim.status))
    .map((claim) => `${claim.id} has status ${claim.status}.`);
}

function recipeWarningLines(database: SqliteDatabase, recipes: ContextRecipe[]): string[] {
  const warnings: string[] = [];

  for (const recipe of recipes) {
    if (["stale", "deprecated", "needs_verification", "proposed", "needs_review"].includes(recipe.status)) {
      warnings.push(`${recipe.id} has status ${recipe.status}.`);
    }

    for (const claimId of recipe.requiredClaims) {
      if (!hydrateClaim(database, claimId)) {
        warnings.push(`${recipe.id} references missing required claim ${claimId}.`);
      }
    }
  }

  return warnings;
}

function planStageWarningLines(database: SqliteDatabase, stage?: PlanRunStageDetail): string[] {
  if (!stage) {
    return [];
  }

  const warnings: string[] = [];

  for (const claimId of stage.claimRefs) {
    if (!hydrateClaim(database, claimId)) {
      warnings.push(`Plan stage ${stage.id} references missing claim ${claimId}.`);
    }
  }

  for (const recipeId of stage.recipeRefs) {
    const recipe = getRecipe(database, recipeId);
    if (!recipe) {
      warnings.push(`Plan stage ${stage.id} references missing recipe ${recipeId}.`);
    }
  }

  return warnings;
}


function scoreFromRank(rank: number): number {
  if (rank < 0) {
    return Number((-rank * 1_000_000).toFixed(6));
  }

  return Number((1 / (1 + rank)).toFixed(6));
}

function parseJson(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function readStringArray(data: Record<string, unknown>, field: string): string[] {
  const value = data[field];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

interface ClaimRow {
  id: string;
  type: string;
  system: string;
  status: string;
  confidence: string;
  severity: string;
  title: string;
  claim: string;
  source_path: string;
  metadata_json: string;
}

interface RecipeRow {
  id: string;
  system: string;
  title: string;
  status: string;
  metadata_json: string;
}

interface RelationRow {
  source_claim_id: string;
  target_claim_id: string;
  relation: string;
  reason: string | null;
  strength: number;
  origin: string;
}
