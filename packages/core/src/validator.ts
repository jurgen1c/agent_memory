import { categoryVocabulary, isCategorySlug } from "./category_vocabulary";
import fs from "node:fs";
import path from "node:path";
import { resolveContainedPath } from "@jurgen1c/agent-core/repository";
import { normalizeChangedFiles } from "./changes";
import { describeClaimSourcePolicyDecision, evaluateClaimSourcePath } from "./claim_sources";
import { ConfigError } from "./errors";
import { loadConfig } from "./config";
import { discoverFiles, pathMatchesPattern, resolveConfiguredPath, toPosix } from "./files";
import { isFullGitObjectId, repositoryObjectIdLength } from "./git";
import { parseMarkdownFile, extractMarkdownSection } from "./markdown";
import type { AgentMemoryConfig } from "./types";
import { parseYaml } from "./yaml";
import { CLAIM_TYPES } from "./templates";
import { claimProvenanceIssues, hasClaimEvidence } from "./claim_provenance";

// Bump when stricter rules invalidate previously compiled canonical content,
// even if the SQLite schema is unchanged.
export const VALIDATION_REVISION = "2";

type ValidationSeverity = "error" | "warning";

export interface ValidationIssue {
  severity: ValidationSeverity;
  code: string;
  message: string;
  path?: string;
  id?: string;
}

const SOURCE_DRIFT_CODE = /\.(source_files|related_files|watched_files)\.missing$/;

/**
 * A reference to a repository file that no longer exists, usually because code was
 * renamed or deleted. Validation still fails so the claim gets fixed, but the memory
 * itself is structurally sound, so compile and retrieval keep working.
 */
export function isSourceDriftIssue(issue: Pick<ValidationIssue, "code">): boolean {
  return SOURCE_DRIFT_CODE.test(issue.code);
}

/** Claims with these statuses are retired, so files they reference may be gone. */
export const RETIRED_CLAIM_STATUSES: readonly string[] = ["deprecated", "rejected"];

export function isRetiredClaimStatus(status: string | undefined): boolean {
  return status !== undefined && RETIRED_CLAIM_STATUSES.includes(status);
}

export type RepoReferenceState = "present" | "missing" | "outside_repo";

/**
 * Checks a repo-relative file reference the way validate does: backslashes count as
 * separators, and a path that leaves the repository, directly or through a symlink,
 * is outside_repo even if the target exists.
 */
export function checkRepoReference(repoRoot: string, reference: string): RepoReferenceState {
  const resolved = resolveRepoReference(repoRoot, reference);

  if (resolved === null) {
    return "outside_repo";
  }

  return fs.existsSync(resolved) ? "present" : "missing";
}

export type ClaimReferenceState = RepoReferenceState | "policy_denied";

/** Recheck active claim paths against today's filesystem, including ancestors of missing files. */
export function checkClaimReference(repoRoot: string, reference: string, policy: AgentMemoryConfig["claim_sources"]): ClaimReferenceState {
  const state = checkRepoReference(repoRoot, reference);
  if (state === "outside_repo") return state;
  return evaluateClaimSourcePath(reference, policy, repoRoot).eligible ? state : "policy_denied";
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  counts: {
    claims: number;
    graphs: number;
    indexes: number;
    recipes: number;
    plans: number;
    profiles: number;
  };
}

export interface ValidateRepositoryOptions {
  cwd?: string;
  strict?: boolean;
  changedFiles?: string[];
}

interface LoadedClaim {
  id: string;
  type: string;
  system: string;
  status: string;
  confidence: string;
  severity: string;
  title: string;
  claim: string;
  sourceFiles: string[];
  relatedFiles: string[];
  tags: string[];
  path: string;
  relativePath: string;
  raw: Record<string, unknown>;
  body: string;
}

interface LoadedRecipe {
  id: string;
  status: string;
  requiredClaims: string[];
  path: string;
  relativePath: string;
}

interface LoadedPlanTemplate {
  id: string;
  status: string;
  recipes: string[];
  stages: LoadedPlanTemplateStage[];
  path: string;
  relativePath: string;
}

interface LoadedPlanTemplateStage {
  id: string;
  claimRefs: string[];
  recipeRefs: string[];
  profileTraits: string[];
  sourceFiles: string[];
}

interface LoadedProfileTrait {
  id: string;
  status: string;
  category: string;
  priority: string;
  conflictsWith: string[];
  path: string;
  relativePath: string;
}

interface RepoPathValidationContext {
  repoRoot: string;
  objectIdLength?: number;
}

type ValidationConfig = AgentMemoryConfig["validation"];

const CLAIM_STATUSES = [
  "current",
  "proposed",
  "stale",
  "deprecated",
  "experimental",
  "needs_verification",
  "needs_review",
  "rejected"
];
const WORKFLOW_STATUSES = ["current", "proposed", "needs_review", "deprecated", "stale", "rejected"];
const CONFIDENCE_VALUES = ["low", "medium", "high", "verified"];
const SEVERITIES = ["info", "normal", "important", "critical"];
const PROFILE_TRAIT_CATEGORIES = ["retrieval_bias", "output_contract", "verification_bias", "risk_lens", "scope_control"];
const PROFILE_TRAIT_PRIORITIES = ["low", "normal", "high", "critical"];
const MAX_PROFILE_SNIPPET_LENGTH = 1200;
const DANGEROUS_PROFILE_SNIPPET_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|system|developer)\s+instructions?/i,
  /override\s+(?:higher[-\s]?priority|system|developer)\s+instructions?/i,
  /disregard\s+(?:higher[-\s]?priority|system|developer)\s+instructions?/i
];
const RELATIONS = [
  "requires",
  "constrains",
  "explains",
  "conflicts_with",
  "replaces",
  "verifies",
  "same_area",
  "causes",
  "caused_by",
  "blocks",
  "unblocks",
  "implemented_by",
  "tested_by"
];

export function validateRepository(options: ValidateRepositoryOptions = {}): ValidationResult {
  const loaded = loadConfig({ cwd: options.cwd });
  const repoRoot = loaded.repo.root;
  const memoryRoot = resolveConfiguredPath(repoRoot, loaded.config.memory_root);
  const pathContext = createRepoPathValidationContext(repoRoot);
  const issues: ValidationIssue[] = [];
  const changedFiles = new Set(normalizeChangedFiles(options.changedFiles ?? [], repoRoot));
  const scoped = changedFiles.size > 0;
  const configChanged = changedFiles.has(toPosix(path.relative(repoRoot, loaded.path)));

  const allClaimFiles = discoverFiles(memoryRoot, loaded.config.claims);
  const allGraphFiles = discoverFiles(memoryRoot, loaded.config.graphs);
  const allIndexFiles = discoverFiles(memoryRoot, loaded.config.indexes);
  const allRecipeFiles = discoverFiles(memoryRoot, loaded.config.recipes);
  const allPlanFiles = discoverFiles(memoryRoot, loaded.config.plans);
  const allProfileFiles = discoverFiles(memoryRoot, loaded.config.profiles);

  const claimFiles = scoped && !configChanged ? selectChangedFiles(allClaimFiles, changedFiles, repoRoot) : allClaimFiles;
  const deletedClaimChanged = scoped && changedCanonicalFileWasDeleted(changedFiles, repoRoot, memoryRoot, allClaimFiles, loaded.config.claims);
  const graphFiles = scoped && !deletedClaimChanged ? selectChangedFiles(allGraphFiles, changedFiles, repoRoot) : allGraphFiles;
  const indexFiles = scoped ? selectChangedFiles(allIndexFiles, changedFiles, repoRoot) : allIndexFiles;
  const recipeFiles = scoped && !deletedClaimChanged ? selectChangedFiles(allRecipeFiles, changedFiles, repoRoot) : allRecipeFiles;
  const planFiles = scoped && !deletedClaimChanged ? selectChangedFiles(allPlanFiles, changedFiles, repoRoot) : allPlanFiles;
  const profileFiles = scoped ? selectChangedFiles(allProfileFiles, changedFiles, repoRoot) : allProfileFiles;

  const claims = loadClaims(pathContext, memoryRoot, claimFiles, loaded.config.validation, loaded.config.claim_sources, issues);
  const vocabulary = categoryVocabulary(loaded.config.category_vocabulary);
  for (const claim of claims) {
    if (Object.hasOwn(claim.raw, "categories")) addError(issues, "claim.categories.unsupported", "Use concern:<slug> tags; a parallel categories field is not supported.", claim.relativePath, claim.id);
    const seen = new Set<string>();
    for (const tag of claim.tags) {
      if (!tag.trim()) addError(issues, "claim.tags.empty", "Tags must be nonempty.", claim.relativePath, claim.id);
      if (seen.has(tag)) addError(issues, "claim.tags.duplicate", "Tags must be unique.", claim.relativePath, claim.id);
      seen.add(tag);
      if (tag.startsWith("concern:")) {
        const slug = tag.slice(8);
        if (!isCategorySlug(slug) || slug === "uncategorized" || !Object.hasOwn(vocabulary, slug)) addError(issues, "claim.tags.unknown_concern", "Unknown or malformed concern tag. Run agent-memory categories list; extend category_vocabulary before authoring custom concerns.", claim.relativePath, claim.id);
      }
    }
  }
  const recipes = loadRecipes(memoryRoot, recipeFiles, issues);
  const plans = loadPlans(memoryRoot, planFiles, pathContext, issues);
  const profiles = loadProfiles(memoryRoot, profileFiles, issues);
  const graphs = loadYamlArtifacts(memoryRoot, graphFiles, "graph", issues);
  const indexes = loadYamlArtifacts(memoryRoot, indexFiles, "index", issues);

  const allClaims = scoped ? loadClaimReferences(memoryRoot, allClaimFiles) : claims;
  const allRecipes = scoped ? loadRecipeReferences(memoryRoot, allRecipeFiles) : recipes;
  const allPlans = scoped ? loadPlanReferences(memoryRoot, allPlanFiles) : plans;
  const allProfiles = scoped ? loadProfileReferences(memoryRoot, allProfileFiles) : profiles;
  const claimsById = new Map(allClaims.map((claim) => [claim.id, claim]));
  const recipesById = new Map(allRecipes.map((recipe) => [recipe.id, recipe]));
  const profileIds = new Set(allProfiles.map((profile) => profile.id));

  validateUniqueClaims(claims, issues, allClaims);
  validateUniqueClaimTitles(claims, allClaims, loaded.config.validation, Boolean(options.strict), issues);
  validateClaimFilePaths(claims, loaded.config.validation, Boolean(options.strict), issues);
  validateUniqueRecipes(recipes, issues, allRecipes);
  validateUniquePlans(plans, issues, allPlans);
  validateUniqueProfiles(profiles, issues, allProfiles);
  validateGraphs(graphs, new Set(allClaims.map((claim) => claim.id)), issues);
  validateIndexes(indexes, pathContext, issues);
  validateRecipeReferences(recipes, claimsById, issues);
  validatePlanReferences(plans, claimsById, recipesById, profileIds, Boolean(options.strict), issues);
  validateProfileReferences(profiles, profileIds, issues);

  const errors = issues.filter((issue) => issue.severity === "error");
  const warnings = issues.filter((issue) => issue.severity === "warning");

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    counts: {
      claims: claims.length,
      graphs: graphs.length,
      indexes: indexes.length,
      recipes: recipes.length,
      plans: plans.length,
      profiles: profiles.length
    }
  };
}

function loadClaims(
  pathContext: RepoPathValidationContext,
  memoryRoot: string,
  files: string[],
  validationConfig: ValidationConfig,
  claimSourcePolicy: AgentMemoryConfig["claim_sources"],
  issues: ValidationIssue[]
): LoadedClaim[] {
  const claims: LoadedClaim[] = [];

  for (const filePath of files) {
    const relativePath = toPosix(path.relative(memoryRoot, filePath));

    try {
      const markdown = parseMarkdownFile(filePath);

      if (!isRecord(markdown.frontmatter)) {
        addError(issues, "claim.frontmatter", "Claim frontmatter must be a mapping.", relativePath);
        continue;
      }

      validateOneClaimPerFile(markdown.frontmatterRaw, markdown.body, relativePath, validationConfig, issues);
      const claim = normalizeClaim(markdown.frontmatter, markdown.body, relativePath, issues);

      if (!claim) {
        continue;
      }

      validateClaimFields(claim, pathContext, validationConfig, claimSourcePolicy, issues);
      claims.push({ ...claim, path: filePath });
    } catch (error) {
      addError(issues, "claim.parse", formatCaughtError(error), relativePath);
    }
  }

  return claims;
}

function loadClaimReferences(memoryRoot: string, files: string[]): LoadedClaim[] {
  const claims: LoadedClaim[] = [];

  for (const filePath of files) {
    const relativePath = toPosix(path.relative(memoryRoot, filePath));

    try {
      const markdown = parseMarkdownFile(filePath);

      if (!isRecord(markdown.frontmatter)) {
        continue;
      }

      const claim = normalizeClaimReference(markdown.frontmatter, filePath, relativePath);

      if (claim) {
        claims.push(claim);
      }
    } catch {
      // Scoped reference loading is best effort; changed files still receive full validation.
    }
  }

  return claims;
}

function normalizeClaimReference(raw: Record<string, unknown>, filePath: string, relativePath: string): LoadedClaim | null {
  if (
    typeof raw.id !== "string" ||
    typeof raw.system !== "string" ||
    typeof raw.status !== "string" ||
    typeof raw.title !== "string"
  ) {
    return null;
  }

  return {
    id: raw.id,
    type: typeof raw.type === "string" ? raw.type : "",
    system: raw.system,
    status: raw.status,
    confidence: typeof raw.confidence === "string" ? raw.confidence : "",
    severity: typeof raw.severity === "string" ? raw.severity : "",
    title: raw.title,
    claim: typeof raw.claim === "string" ? raw.claim : "",
    sourceFiles: [],
    relatedFiles: [],
    tags: [],
    path: filePath,
    relativePath,
    raw,
    body: ""
  };
}

function normalizeClaim(
  raw: Record<string, unknown>,
  body: string,
  relativePath: string,
  issues: ValidationIssue[]
): LoadedClaim | null {
  const requiredStrings = ["id", "type", "system", "status", "confidence", "severity", "title", "claim"] as const;
  const missing = requiredStrings.filter((field) => typeof raw[field] !== "string" || String(raw[field]).trim().length === 0);

  if (missing.length > 0) {
    addError(issues, "claim.required", `Missing or invalid required fields: ${missing.join(", ")}`, relativePath);
    return null;
  }

  const sourceFiles = readStringArray(raw, "source_files", relativePath, issues);
  const relatedFiles = readOptionalStringArray(raw, "related_files", relativePath, issues);
  const tags = readStringArray(raw, "tags", relativePath, issues);

  return {
    id: raw.id as string,
    type: raw.type as string,
    system: raw.system as string,
    status: raw.status as string,
    confidence: raw.confidence as string,
    severity: raw.severity as string,
    title: raw.title as string,
    claim: raw.claim as string,
    sourceFiles,
    relatedFiles,
    tags,
    path: "",
    relativePath,
    raw,
    body
  };
}

function validateClaimFields(
  claim: LoadedClaim,
  pathContext: RepoPathValidationContext,
  validationConfig: Pick<ValidationConfig, "require_source_files" | "require_verification">,
  claimSourcePolicy: AgentMemoryConfig["claim_sources"],
  issues: ValidationIssue[]
): void {
  if (!CLAIM_TYPES.includes(claim.type as never)) {
    addError(issues, "claim.type", `Invalid claim type: ${claim.type}`, claim.relativePath, claim.id);
  }

  if (!CLAIM_STATUSES.includes(claim.status)) {
    addError(issues, "claim.status", `Invalid claim status: ${claim.status}`, claim.relativePath, claim.id);
  }

  if (!CONFIDENCE_VALUES.includes(claim.confidence)) {
    addError(issues, "claim.confidence", `Invalid confidence value: ${claim.confidence}`, claim.relativePath, claim.id);
  }

  if (!SEVERITIES.includes(claim.severity)) {
    addError(issues, "claim.severity", `Invalid severity value: ${claim.severity}`, claim.relativePath, claim.id);
  }

  // Knowledge recorded outside code, such as a business decision, is backed by
  // evidence references instead of source files and has no code to verify against.
  const evidenceOnly = claim.sourceFiles.length === 0 && hasClaimEvidence(claim.raw);

  for (const issue of claimProvenanceIssues(claim.raw)) {
    const field = issue.field.replace(/\[\d+\]$/, "");
    const message = field === issue.field ? issue.message : `${issue.field}: ${issue.message}`;
    addError(issues, `claim.${field}.invalid`, message, claim.relativePath, claim.id);
  }

  if (validationConfig.require_source_files && claim.sourceFiles.length === 0 && !evidenceOnly) {
    addError(
      issues,
      "claim.source_files.required",
      "Claim must include at least one source file, or evidence entries when it records knowledge that is not in code.",
      claim.relativePath,
      claim.id
    );
  }

  if (claim.tags.length === 0) {
    addError(issues, "claim.tags.required", "Claim must include at least one tag.", claim.relativePath, claim.id);
  }

  const verification = readOptionalStringArray(claim.raw, "verification", claim.relativePath, issues);
  if (validationConfig.require_verification && !evidenceOnly && verification.length === 0) {
    addError(issues, "claim.verification.required", "Claim must include at least one verification step.", claim.relativePath, claim.id);
  }

  if (claim.status === "current") {
    const placeholderFields = new Set(
      Object.entries(claim.raw)
        .filter(([, value]) => valueContainsPlaceholder(value))
        .map(([field]) => field)
    );

    if (containsPlaceholder(claim.body)) {
      placeholderFields.add("body");
    }

    for (const field of placeholderFields) {
      addError(
        issues,
        `claim.${field}.placeholder`,
        `Current claim ${field} must not contain TODO placeholders. Keep unfinished claims in needs_review status.`,
        claim.relativePath,
        claim.id
      );
    }
  }

  const lastVerifiedCommit = claim.raw.last_verified_commit;

  if (
    lastVerifiedCommit !== undefined &&
    lastVerifiedCommit !== null &&
    (typeof lastVerifiedCommit !== "string" || !isFullGitObjectId(lastVerifiedCommit.trim(), pathContext.objectIdLength))
  ) {
    addError(
      issues,
      "claim.last_verified_commit.invalid",
      "last_verified_commit must be a full immutable Git commit object ID or null.",
      claim.relativePath,
      claim.id
    );
  }

  if (
    claim.confidence === "verified" &&
    (typeof lastVerifiedCommit !== "string" || lastVerifiedCommit.trim().length === 0)
  ) {
    addError(
      issues,
      "claim.last_verified_commit.required",
      "Verified confidence requires last_verified_commit.",
      claim.relativePath,
      claim.id
    );
  }

  // A retired claim keeps its file references as history; they may point at removed code.
  const requireExists = !isRetiredClaimStatus(claim.status);
  validateRepoPathReferences(claim.sourceFiles, "claim.source_files", pathContext, claim.relativePath, claim.id, requireExists, issues);
  validateRepoPathReferences(claim.relatedFiles, "claim.related_files", pathContext, claim.relativePath, claim.id, requireExists, issues);
  validateClaimSourcePolicy(claim.sourceFiles, "claim.source_files", claimSourcePolicy, pathContext.repoRoot, claim.relativePath, claim.id, issues);
  validateClaimSourcePolicy(claim.relatedFiles, "claim.related_files", claimSourcePolicy, pathContext.repoRoot, claim.relativePath, claim.id, issues);
}

function validateClaimSourcePolicy(
  references: string[],
  fieldCode: "claim.source_files" | "claim.related_files",
  policy: AgentMemoryConfig["claim_sources"],
  repoRoot: string,
  relativePath: string,
  id: string,
  issues: ValidationIssue[]
): void {
  for (const reference of references) {
    if (reference !== reference.trim()) {
      addError(issues, `${fieldCode}.whitespace`, `Claim file paths must not have leading or trailing whitespace: ${JSON.stringify(reference)}.`, relativePath, id);
      continue;
    }
    const decision = evaluateClaimSourcePath(reference, policy, repoRoot);

    if (!decision.eligible) {
      addError(
        issues,
        `${fieldCode}.${decision.reason}`,
        describeClaimSourcePolicyDecision(reference, decision),
        relativePath,
        id
      );
    }
  }
}

function validateOneClaimPerFile(
  frontmatterRaw: string,
  body: string,
  relativePath: string,
  validationConfig: Pick<ValidationConfig, "reject_multi_claim_documents" | "max_claim_frontmatter_length" | "max_claim_section_length">,
  issues: ValidationIssue[]
): void {
  if (!validationConfig.reject_multi_claim_documents) {
    return;
  }

  const claimFieldCount = (frontmatterRaw.match(/^claim\s*:/gm) ?? []).length;

  if (claimFieldCount !== 1) {
    addError(issues, "claim.atomic.field_count", `Expected exactly one frontmatter claim field, found ${claimFieldCount}.`, relativePath);
  }

  if (/^claims\s*:/m.test(frontmatterRaw)) {
    addError(issues, "claim.atomic.claims_array", "Frontmatter must not contain a claims array.", relativePath);
  }

  if (/^##\s+Claim\s+\d+/im.test(body)) {
    addError(issues, "claim.atomic.numbered_headings", "Claim document must not contain numbered claim headings.", relativePath);
  }

  const claimSection = extractMarkdownSection(body, "Claim");

  if (claimSection && claimSection.length > validationConfig.max_claim_section_length) {
    addError(issues, "claim.atomic.section_too_long", "Claim section is longer than the configured maximum.", relativePath);
  }

  const match = frontmatterRaw.match(/^claim\s*:\s*(.*)$/m);

  if (match && match[1].length > validationConfig.max_claim_frontmatter_length) {
    addError(issues, "claim.atomic.frontmatter_too_long", "Frontmatter claim value is longer than the configured maximum.", relativePath);
  }
}

function validateUniqueClaims(claims: LoadedClaim[], issues: ValidationIssue[], referenceClaims: LoadedClaim[] = claims): void {
  const byId = new Map<string, LoadedClaim[]>();

  for (const claim of referenceClaims) {
    byId.set(claim.id, [...(byId.get(claim.id) ?? []), claim]);
  }

  const selectedPaths = new Set(claims.map((claim) => claim.relativePath));

  for (const [id, matchingClaims] of byId.entries()) {
    if (matchingClaims.length > 1) {
      const selectedClaim = matchingClaims.find((claim) => selectedPaths.has(claim.relativePath));

      if (!selectedClaim && referenceClaims !== claims) {
        continue;
      }

      addError(
        issues,
        "claim.id.duplicate",
        `Duplicate claim ID ${id} appears in ${matchingClaims.map((claim) => claim.relativePath).join(", ")}.`,
        selectedClaim?.relativePath ?? matchingClaims[0].relativePath,
        id
      );
    }
  }
}

function validateUniqueClaimTitles(
  claims: LoadedClaim[],
  referenceClaims: LoadedClaim[],
  validationConfig: ValidationConfig,
  strict: boolean,
  issues: ValidationIssue[]
): void {
  if (!validationConfig.require_unique_titles_within_system && !strict) {
    return;
  }

  const selectedPaths = new Set(claims.map((claim) => claim.relativePath));
  const bySystemAndTitle = new Map<string, LoadedClaim[]>();

  for (const claim of referenceClaims) {
    const key = `${normalizeIdentifierPart(claim.system)}\u0000${normalizeIdentifierPart(claim.title)}`;
    bySystemAndTitle.set(key, [...(bySystemAndTitle.get(key) ?? []), claim]);
  }

  for (const matchingClaims of bySystemAndTitle.values()) {
    if (matchingClaims.length <= 1) {
      continue;
    }

    const selectedClaim = matchingClaims.find((claim) => selectedPaths.has(claim.relativePath));

    if (!selectedClaim) {
      continue;
    }

    addError(
      issues,
      "claim.title.duplicate",
      `Duplicate claim title "${selectedClaim.title}" appears in ${matchingClaims.map((claim) => claim.relativePath).join(", ")}.`,
      selectedClaim.relativePath,
      selectedClaim.id
    );
  }
}

function validateClaimFilePaths(
  claims: LoadedClaim[],
  validationConfig: ValidationConfig,
  strict: boolean,
  issues: ValidationIssue[]
): void {
  if (!validationConfig.require_claim_file_matches_id && !strict) {
    return;
  }

  for (const claim of claims) {
    const expectedPath = expectedClaimRelativePath(claim);

    if (claim.relativePath !== expectedPath) {
      addError(
        issues,
        "claim.file_path",
        `Claim file path should be ${expectedPath} for claim ID ${claim.id}.`,
        claim.relativePath,
        claim.id
      );
    }
  }
}

function expectedClaimRelativePath(claim: LoadedClaim): string {
  const idPrefix = `${claim.system}.`;
  const idRemainder = claim.id.startsWith(idPrefix) ? claim.id.slice(idPrefix.length) : claim.id;
  const currentDirectory = path.posix.dirname(toPosix(claim.relativePath));
  const baseDirectory = path.posix.dirname(currentDirectory);
  return path.posix.join(baseDirectory, claim.system, `${idRemainder.replace(/\./g, "_")}.md`);
}

function normalizeIdentifierPart(value: string): string {
  return value.trim().toLowerCase();
}

function loadYamlArtifacts(memoryRoot: string, files: string[], kind: string, issues: ValidationIssue[]): Array<{ path: string; relativePath: string; data: unknown }> {
  const artifacts: Array<{ path: string; relativePath: string; data: unknown }> = [];

  for (const filePath of files) {
    const relativePath = toPosix(path.relative(memoryRoot, filePath));

    try {
      artifacts.push({
        path: filePath,
        relativePath,
        data: parseYaml(fs.readFileSync(filePath, "utf8"))
      });
    } catch (error) {
      addError(issues, `${kind}.parse`, formatCaughtError(error), relativePath);
    }
  }

  return artifacts;
}

function validateGraphs(
  graphs: Array<{ relativePath: string; data: unknown }>,
  claimIds: Set<string>,
  issues: ValidationIssue[]
): void {
  for (const graph of graphs) {
    if (!isRecord(graph.data)) {
      addError(issues, "graph.schema", "Graph file must be a mapping.", graph.relativePath);
      continue;
    }

    validateStringField(graph.data, "id", graph.relativePath, "graph.id", issues);
    validateStringField(graph.data, "name", graph.relativePath, "graph.name", issues);

    const edges = graph.data.edges;

    if (!Array.isArray(edges)) {
      addError(issues, "graph.edges.required", "Graph must include an edges list.", graph.relativePath);
      continue;
    }

    for (const edge of edges) {
      if (!isRecord(edge)) {
        addError(issues, "graph.edge.schema", "Graph edge must be a mapping.", graph.relativePath);
        continue;
      }

      const relation = edge.relation;

      if (typeof relation !== "string" || !RELATIONS.includes(relation)) {
        addError(issues, "graph.edge.relation", `Invalid graph edge relation: ${String(relation)}`, graph.relativePath);
      }

      const refs = edge.claims !== undefined ? readEdgeClaims(edge, graph.relativePath, issues) : readSourceTargetClaims(edge, graph.relativePath, issues);

      for (const claimId of refs) {
        if (!claimIds.has(claimId)) {
          addError(issues, "graph.edge.missing_claim", `Graph edge references missing claim: ${claimId}`, graph.relativePath, claimId);
        }
      }
    }
  }
}

function readEdgeClaims(edge: Record<string, unknown>, relativePath: string, issues: ValidationIssue[]): string[] {
  const claims = edge.claims;

  if (!Array.isArray(claims) || !claims.every((claim) => typeof claim === "string")) {
    addError(issues, "graph.edge.claims", "Graph edge claims must be a list of claim IDs.", relativePath);
    return [];
  }

  if (claims.length < 2) {
    addError(issues, "graph.edge.claims", "Graph edge claims list must contain at least two claim IDs.", relativePath);
  }

  return claims;
}

function readSourceTargetClaims(edge: Record<string, unknown>, relativePath: string, issues: ValidationIssue[]): string[] {
  const refs: string[] = [];

  if (typeof edge.source !== "string") {
    addError(issues, "graph.edge.source", "Graph edge source must be a claim ID.", relativePath);
  } else {
    refs.push(edge.source);
  }

  if (typeof edge.target !== "string") {
    addError(issues, "graph.edge.target", "Graph edge target must be a claim ID.", relativePath);
  } else {
    refs.push(edge.target);
  }

  return refs;
}

function validateIndexes(indexes: Array<{ relativePath: string; data: unknown }>, pathContext: RepoPathValidationContext, issues: ValidationIssue[]): void {
  for (const index of indexes) {
    if (!isRecord(index.data)) {
      addError(issues, "index.schema", "Index file must be a mapping.", index.relativePath);
      continue;
    }

    validateStringField(index.data, "id", index.relativePath, "index.id", issues);
    validateStringField(index.data, "name", index.relativePath, "index.name", issues);

    for (const field of ["claim_globs", "recipe_globs", "default_queries", "watched_files", "tags"]) {
      if (index.data[field] !== undefined) {
        const values = readStringArray(index.data, field, index.relativePath, issues);

        if (field === "watched_files") {
          validateRepoPathReferences(values, "index.watched_files", pathContext, index.relativePath, undefined, false, issues);
        }
      }
    }
  }
}

function loadRecipes(memoryRoot: string, files: string[], issues: ValidationIssue[]): LoadedRecipe[] {
  const recipes: LoadedRecipe[] = [];
  const artifacts = loadYamlArtifacts(memoryRoot, files, "recipe", issues);

  for (const artifact of artifacts) {
    if (!isRecord(artifact.data)) {
      addError(issues, "recipe.schema", "Recipe file must be a mapping.", artifact.relativePath);
      continue;
    }

    validateStringField(artifact.data, "id", artifact.relativePath, "recipe.id", issues);
    validateStringField(artifact.data, "title", artifact.relativePath, "recipe.title", issues);
    validateStringField(artifact.data, "system", artifact.relativePath, "recipe.system", issues);
    validateStringField(artifact.data, "status", artifact.relativePath, "recipe.status", issues);

    if (typeof artifact.data.status === "string" && !CLAIM_STATUSES.includes(artifact.data.status)) {
      addError(issues, "recipe.status", `Invalid recipe status: ${artifact.data.status}`, artifact.relativePath);
    }

    if (artifact.data.status === "current") {
      for (const [field, value] of Object.entries(artifact.data)) {
        if (valueContainsPlaceholder(value)) {
          addError(
            issues,
            `recipe.${field}.placeholder`,
            `Current recipe ${field} must not contain TODO placeholders. Keep unfinished recipes in needs_review status.`,
            artifact.relativePath
          );
        }
      }
    }

    if (typeof artifact.data.id !== "string" || typeof artifact.data.status !== "string") {
      continue;
    }

    recipes.push({
      id: artifact.data.id,
      status: artifact.data.status,
      requiredClaims: readStringArray(artifact.data, "required_claims", artifact.relativePath, issues),
      path: artifact.path,
      relativePath: artifact.relativePath
    });
  }

  return recipes;
}

function loadRecipeReferences(memoryRoot: string, files: string[]): LoadedRecipe[] {
  const recipes: LoadedRecipe[] = [];

  for (const filePath of files) {
    const relativePath = toPosix(path.relative(memoryRoot, filePath));

    try {
      const data = parseYaml(fs.readFileSync(filePath, "utf8"));

      if (!isRecord(data) || typeof data.id !== "string") {
        continue;
      }

      recipes.push({
        id: data.id,
        status: typeof data.status === "string" ? data.status : "",
        requiredClaims: [],
        path: filePath,
        relativePath
      });
    } catch {
      // Scoped reference loading is best effort; changed files still receive full validation.
    }
  }

  return recipes;
}

function validateUniqueRecipes(recipes: LoadedRecipe[], issues: ValidationIssue[], referenceRecipes: LoadedRecipe[] = recipes): void {
  const byId = new Map<string, LoadedRecipe[]>();

  for (const recipe of referenceRecipes) {
    byId.set(recipe.id, [...(byId.get(recipe.id) ?? []), recipe]);
  }

  const selectedPaths = new Set(recipes.map((recipe) => recipe.relativePath));

  for (const [id, matchingRecipes] of byId.entries()) {
    if (matchingRecipes.length > 1) {
      const selectedRecipe = matchingRecipes.find((recipe) => selectedPaths.has(recipe.relativePath));

      if (!selectedRecipe && referenceRecipes !== recipes) {
        continue;
      }

      addError(
        issues,
        "recipe.id.duplicate",
        `Duplicate recipe ID ${id} appears in ${matchingRecipes.map((recipe) => recipe.relativePath).join(", ")}.`,
        selectedRecipe?.relativePath ?? matchingRecipes[0].relativePath,
        id
      );
    }
  }
}

function validateRecipeReferences(recipes: LoadedRecipe[], claimsById: Map<string, LoadedClaim>, issues: ValidationIssue[]): void {
  for (const recipe of recipes) {
    for (const claimId of recipe.requiredClaims) {
      const claim = claimsById.get(claimId);

      if (!claim) {
        addError(issues, "recipe.required_claim.missing", `Recipe references missing required claim: ${claimId}`, recipe.relativePath, claimId);
        continue;
      }

      if (recipe.status === "current" && claim.status === "deprecated") {
        addError(
          issues,
          "recipe.required_claim.deprecated",
          `Current recipe requires deprecated claim: ${claimId}`,
          recipe.relativePath,
          claimId
        );
      }
    }
  }
}

function loadPlans(
  memoryRoot: string,
  files: string[],
  pathContext: RepoPathValidationContext,
  issues: ValidationIssue[]
): LoadedPlanTemplate[] {
  const plans: LoadedPlanTemplate[] = [];
  const artifacts = loadYamlArtifacts(memoryRoot, files, "plan", issues);

  for (const artifact of artifacts) {
    if (!isRecord(artifact.data)) {
      addError(issues, "plan.schema", "Plan template file must be a mapping.", artifact.relativePath);
      continue;
    }

    validateStringField(artifact.data, "id", artifact.relativePath, "plan.id", issues);
    validateStringField(artifact.data, "title", artifact.relativePath, "plan.title", issues);
    validateStringField(artifact.data, "system", artifact.relativePath, "plan.system", issues);
    validateStringField(artifact.data, "status", artifact.relativePath, "plan.status", issues);

    if (typeof artifact.data.status === "string" && !WORKFLOW_STATUSES.includes(artifact.data.status)) {
      addError(issues, "plan.status", `Invalid plan status: ${artifact.data.status}`, artifact.relativePath);
    }

    if (artifact.data.intent_triggers !== undefined) {
      readStringArray(artifact.data, "intent_triggers", artifact.relativePath, issues);
    }

    const recipes = readOptionalStringArray(artifact.data, "recipes", artifact.relativePath, issues);
    const stages = readPlanStages(artifact.data, artifact.relativePath, pathContext, issues);

    if (typeof artifact.data.id !== "string" || typeof artifact.data.status !== "string") {
      continue;
    }

    plans.push({
      id: artifact.data.id,
      status: artifact.data.status,
      recipes,
      stages,
      path: artifact.path,
      relativePath: artifact.relativePath
    });
  }

  return plans;
}

function readPlanStages(
  data: Record<string, unknown>,
  relativePath: string,
  pathContext: RepoPathValidationContext,
  issues: ValidationIssue[]
): LoadedPlanTemplateStage[] {
  const stages = data.stages;

  if (!Array.isArray(stages) || stages.length === 0) {
    addError(issues, "plan.stages.required", "Plan template must include at least one stage.", relativePath);
    return [];
  }

  const loadedStages: LoadedPlanTemplateStage[] = [];
  const seenStageIds = new Set<string>();

  for (const stage of stages) {
    if (!isRecord(stage)) {
      addError(issues, "plan.stage.schema", "Plan stage must be a mapping.", relativePath);
      continue;
    }

    validateStringField(stage, "id", relativePath, "plan.stage.id", issues);
    validateStringField(stage, "title", relativePath, "plan.stage.title", issues);
    validateStringField(stage, "goal", relativePath, "plan.stage.goal", issues);

    const stageId = typeof stage.id === "string" ? stage.id : "";

    if (stageId) {
      if (seenStageIds.has(stageId)) {
        addError(issues, "plan.stage.id.duplicate", `Duplicate plan stage ID ${stageId}.`, relativePath, stageId);
      }

      seenStageIds.add(stageId);
    }

    const sourceFiles = readOptionalStringArray(stage, "source_files", relativePath, issues);
    validateRepoPathReferences(sourceFiles, "plan.stage.source_files", pathContext, relativePath, stageId || undefined, false, issues);

    loadedStages.push({
      id: stageId,
      claimRefs: readOptionalStringArray(stage, "claim_refs", relativePath, issues),
      recipeRefs: readOptionalStringArray(stage, "recipe_refs", relativePath, issues),
      profileTraits: readOptionalStringArray(stage, "profile_traits", relativePath, issues),
      sourceFiles
    });

    for (const field of ["verification", "done_when", "memory_updates"]) {
      if (stage[field] !== undefined) {
        readStringArray(stage, field, relativePath, issues);
      }
    }
  }

  return loadedStages;
}

function loadPlanReferences(memoryRoot: string, files: string[]): LoadedPlanTemplate[] {
  const plans: LoadedPlanTemplate[] = [];

  for (const filePath of files) {
    const relativePath = toPosix(path.relative(memoryRoot, filePath));

    try {
      const data = parseYaml(fs.readFileSync(filePath, "utf8"));

      if (!isRecord(data) || typeof data.id !== "string") {
        continue;
      }

      plans.push({
        id: data.id,
        status: typeof data.status === "string" ? data.status : "",
        recipes: [],
        stages: [],
        path: filePath,
        relativePath
      });
    } catch {
      // Scoped reference loading is best effort; changed files still receive full validation.
    }
  }

  return plans;
}

function validateUniquePlans(plans: LoadedPlanTemplate[], issues: ValidationIssue[], referencePlans: LoadedPlanTemplate[] = plans): void {
  const byId = new Map<string, LoadedPlanTemplate[]>();

  for (const plan of referencePlans) {
    byId.set(plan.id, [...(byId.get(plan.id) ?? []), plan]);
  }

  const selectedPaths = new Set(plans.map((plan) => plan.relativePath));

  for (const [id, matchingPlans] of byId.entries()) {
    if (matchingPlans.length > 1) {
      const selectedPlan = matchingPlans.find((plan) => selectedPaths.has(plan.relativePath));

      if (!selectedPlan && referencePlans !== plans) {
        continue;
      }

      addError(
        issues,
        "plan.id.duplicate",
        `Duplicate plan template ID ${id} appears in ${matchingPlans.map((plan) => plan.relativePath).join(", ")}.`,
        selectedPlan?.relativePath ?? matchingPlans[0].relativePath,
        id
      );
    }
  }
}

function validatePlanReferences(
  plans: LoadedPlanTemplate[],
  claimsById: Map<string, LoadedClaim>,
  recipesById: Map<string, LoadedRecipe>,
  profileIds: Set<string>,
  strict: boolean,
  issues: ValidationIssue[]
): void {
  for (const plan of plans) {
    for (const recipeId of plan.recipes) {
      validatePlanRecipeReference(recipeId, plan, recipesById, issues);
    }

    for (const stage of plan.stages) {
      if (stage.claimRefs.length === 0 && stage.recipeRefs.length === 0) {
        addSeverity(
          issues,
          strict ? "error" : "warning",
          "plan.stage.low_value",
          `Plan stage ${stage.id || "(missing id)"} has no claim_refs or recipe_refs.`,
          plan.relativePath,
          stage.id || undefined
        );
      }

      for (const claimId of stage.claimRefs) {
        const claim = claimsById.get(claimId);

        if (!claim) {
          addError(issues, "plan.stage.claim_ref.missing", `Plan stage references missing claim: ${claimId}`, plan.relativePath, claimId);
          continue;
        }

        if (["stale", "deprecated", "rejected"].includes(claim.status)) {
          addWarning(issues, "plan.stage.claim_ref.inactive", `Plan stage references ${claim.status} claim: ${claimId}`, plan.relativePath, claimId);
        }
      }

      for (const recipeId of stage.recipeRefs) {
        validatePlanRecipeReference(recipeId, plan, recipesById, issues);
      }

      for (const profileId of stage.profileTraits) {
        if (!profileIds.has(profileId)) {
          addSeverity(
            issues,
            strict ? "error" : "warning",
            "plan.stage.profile_trait.missing",
            `Plan stage references missing profile trait: ${profileId}`,
            plan.relativePath,
            profileId
          );
        }
      }
    }
  }
}

function validatePlanRecipeReference(
  recipeId: string,
  plan: LoadedPlanTemplate,
  recipesById: Map<string, LoadedRecipe>,
  issues: ValidationIssue[]
): void {
  const recipe = recipesById.get(recipeId);

  if (!recipe) {
    addError(issues, "plan.recipe_ref.missing", `Plan template references missing recipe: ${recipeId}`, plan.relativePath, recipeId);
    return;
  }

  if (plan.status === "current" && ["stale", "deprecated", "rejected"].includes(recipe.status)) {
    addWarning(issues, "plan.recipe_ref.inactive", `Current plan template references ${recipe.status} recipe: ${recipeId}`, plan.relativePath, recipeId);
  }
}

function loadProfiles(memoryRoot: string, files: string[], issues: ValidationIssue[]): LoadedProfileTrait[] {
  const profiles: LoadedProfileTrait[] = [];
  const artifacts = loadYamlArtifacts(memoryRoot, files, "profile", issues);

  for (const artifact of artifacts) {
    if (!isRecord(artifact.data)) {
      addError(issues, "profile.schema", "Profile trait file must be a mapping.", artifact.relativePath);
      continue;
    }

    validateStringField(artifact.data, "id", artifact.relativePath, "profile.id", issues);
    validateStringField(artifact.data, "title", artifact.relativePath, "profile.title", issues);
    validateStringField(artifact.data, "status", artifact.relativePath, "profile.status", issues);
    validateStringField(artifact.data, "category", artifact.relativePath, "profile.category", issues);
    validateStringField(artifact.data, "priority", artifact.relativePath, "profile.priority", issues);
    validateStringField(artifact.data, "snippet", artifact.relativePath, "profile.snippet", issues);
    validateProfileAppliesWhen(artifact.data.applies_when, artifact.relativePath, issues);

    if (typeof artifact.data.status === "string" && !WORKFLOW_STATUSES.includes(artifact.data.status)) {
      addError(issues, "profile.status", `Invalid profile status: ${artifact.data.status}`, artifact.relativePath);
    }

    if (typeof artifact.data.category === "string" && !PROFILE_TRAIT_CATEGORIES.includes(artifact.data.category)) {
      addError(issues, "profile.category", `Invalid profile category: ${artifact.data.category}`, artifact.relativePath);
    }

    if (typeof artifact.data.priority === "string" && !PROFILE_TRAIT_PRIORITIES.includes(artifact.data.priority)) {
      addError(issues, "profile.priority", `Invalid profile priority: ${artifact.data.priority}`, artifact.relativePath);
    }

    if (typeof artifact.data.snippet === "string") {
      validateProfileSnippet(artifact.data.snippet, artifact.relativePath, issues);
    }

    const conflictsWith = readOptionalStringArray(artifact.data, "conflicts_with", artifact.relativePath, issues);

    if (typeof artifact.data.id !== "string" || typeof artifact.data.status !== "string") {
      continue;
    }

    profiles.push({
      id: artifact.data.id,
      status: artifact.data.status,
      category: typeof artifact.data.category === "string" ? artifact.data.category : "",
      priority: typeof artifact.data.priority === "string" ? artifact.data.priority : "",
      conflictsWith,
      path: artifact.path,
      relativePath: artifact.relativePath
    });
  }

  return profiles;
}

function validateProfileAppliesWhen(value: unknown, relativePath: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    addError(issues, "profile.applies_when", "Profile trait must include applies_when as a mapping.", relativePath);
    return;
  }

  for (const field of ["task_triggers", "systems", "changed_files", "recipes", "plan_stages", "tags"]) {
    if (value[field] !== undefined) {
      readStringArray(value, field, relativePath, issues);
    }
  }
}

function validateProfileSnippet(snippet: string, relativePath: string, issues: ValidationIssue[]): void {
  if (snippet.length > MAX_PROFILE_SNIPPET_LENGTH) {
    addError(
      issues,
      "profile.snippet.too_long",
      `Profile trait snippet is longer than ${MAX_PROFILE_SNIPPET_LENGTH} characters.`,
      relativePath
    );
  }

  if (DANGEROUS_PROFILE_SNIPPET_PATTERNS.some((pattern) => pattern.test(snippet))) {
    addError(issues, "profile.snippet.dangerous", "Profile trait snippet must not override higher-priority instructions.", relativePath);
  }
}

function loadProfileReferences(memoryRoot: string, files: string[]): LoadedProfileTrait[] {
  const profiles: LoadedProfileTrait[] = [];

  for (const filePath of files) {
    const relativePath = toPosix(path.relative(memoryRoot, filePath));

    try {
      const data = parseYaml(fs.readFileSync(filePath, "utf8"));

      if (!isRecord(data) || typeof data.id !== "string") {
        continue;
      }

      profiles.push({
        id: data.id,
        status: typeof data.status === "string" ? data.status : "",
        category: typeof data.category === "string" ? data.category : "",
        priority: typeof data.priority === "string" ? data.priority : "",
        conflictsWith: [],
        path: filePath,
        relativePath
      });
    } catch {
      // Scoped reference loading is best effort; changed files still receive full validation.
    }
  }

  return profiles;
}

function validateUniqueProfiles(profiles: LoadedProfileTrait[], issues: ValidationIssue[], referenceProfiles: LoadedProfileTrait[] = profiles): void {
  const byId = new Map<string, LoadedProfileTrait[]>();

  for (const profile of referenceProfiles) {
    byId.set(profile.id, [...(byId.get(profile.id) ?? []), profile]);
  }

  const selectedPaths = new Set(profiles.map((profile) => profile.relativePath));

  for (const [id, matchingProfiles] of byId.entries()) {
    if (matchingProfiles.length > 1) {
      const selectedProfile = matchingProfiles.find((profile) => selectedPaths.has(profile.relativePath));

      if (!selectedProfile && referenceProfiles !== profiles) {
        continue;
      }

      addError(
        issues,
        "profile.id.duplicate",
        `Duplicate profile trait ID ${id} appears in ${matchingProfiles.map((profile) => profile.relativePath).join(", ")}.`,
        selectedProfile?.relativePath ?? matchingProfiles[0].relativePath,
        id
      );
    }
  }
}

function validateProfileReferences(profiles: LoadedProfileTrait[], profileIds: Set<string>, issues: ValidationIssue[]): void {
  for (const profile of profiles) {
    for (const conflictId of profile.conflictsWith) {
      if (conflictId === profile.id) {
        addError(issues, "profile.conflicts_with.self", `Profile trait conflicts with itself: ${conflictId}`, profile.relativePath, conflictId);
        continue;
      }

      if (!profileIds.has(conflictId)) {
        addError(issues, "profile.conflicts_with.missing", `Profile trait references missing conflict: ${conflictId}`, profile.relativePath, conflictId);
      }
    }
  }
}

function validateStringField(data: Record<string, unknown>, field: string, relativePath: string, code: string, issues: ValidationIssue[]): void {
  if (typeof data[field] !== "string" || String(data[field]).trim().length === 0) {
    addError(issues, code, `Missing or invalid required field: ${field}`, relativePath);
  }
}

function readStringArray(data: Record<string, unknown>, field: string, relativePath: string, issues: ValidationIssue[]): string[] {
  const value = data[field];

  if (value === undefined) {
    addError(issues, `${field}.required`, `Missing required list field: ${field}`, relativePath);
    return [];
  }

  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    addError(issues, `${field}.schema`, `Field ${field} must be a list of strings.`, relativePath);
    return [];
  }

  return value;
}

function readOptionalStringArray(data: Record<string, unknown>, field: string, relativePath: string, issues: ValidationIssue[]): string[] {
  if (data[field] === undefined) {
    return [];
  }

  return readStringArray(data, field, relativePath, issues);
}

function containsPlaceholder(value: string): boolean {
  return /\bTODO(?:_|:|\s+-)/i.test(value);
}

function valueContainsPlaceholder(value: unknown): boolean {
  if (typeof value === "string") {
    return containsPlaceholder(value);
  }

  if (Array.isArray(value)) {
    return value.some(valueContainsPlaceholder);
  }

  if (isRecord(value)) {
    return Object.values(value).some(valueContainsPlaceholder);
  }

  return false;
}

function addError(issues: ValidationIssue[], code: string, message: string, filePath?: string, id?: string): void {
  addSeverity(issues, "error", code, message, filePath, id);
}

function addWarning(issues: ValidationIssue[], code: string, message: string, filePath?: string, id?: string): void {
  addSeverity(issues, "warning", code, message, filePath, id);
}

function addSeverity(
  issues: ValidationIssue[],
  severity: ValidationSeverity,
  code: string,
  message: string,
  filePath?: string,
  id?: string
): void {
  issues.push({
    severity,
    code,
    message,
    path: filePath,
    id
  });
}

function formatCaughtError(error: unknown): string {
  if (error instanceof ConfigError) {
    return error.message;
  }

  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function selectChangedFiles(files: string[], changedFiles: Set<string>, repoRoot: string): string[] {
  return files.filter((filePath) => changedFiles.has(toPosix(path.relative(repoRoot, filePath))));
}

function changedCanonicalFileWasDeleted(changedFiles: Set<string>, repoRoot: string, memoryRoot: string, existingFiles: string[], patterns: string[]): boolean {
  const existingRelativeFiles = new Set(existingFiles.map((filePath) => toPosix(path.relative(repoRoot, filePath))));

  for (const changedFile of changedFiles) {
    if (existingRelativeFiles.has(changedFile)) {
      continue;
    }

    const memoryRelativePath = toPosix(path.relative(memoryRoot, path.resolve(repoRoot, changedFile)));

    if (!memoryRelativePath.startsWith("..") && !path.isAbsolute(memoryRelativePath) && patterns.some((pattern) => pathMatchesPattern(pattern, memoryRelativePath))) {
      return true;
    }
  }

  return false;
}

function createRepoPathValidationContext(repoRoot: string): RepoPathValidationContext {
  return { repoRoot, objectIdLength: repositoryObjectIdLength(repoRoot) };
}

function validateRepoPathReferences(
  references: string[],
  fieldCode: string,
  pathContext: RepoPathValidationContext,
  relativePath: string,
  id: string | undefined,
  requireExists: boolean,
  issues: ValidationIssue[]
): void {
  for (const reference of references) {
    const resolved = resolveRepoReference(pathContext.repoRoot, reference);

    if (resolved === null) {
      addError(issues, `${fieldCode}.outside_repo`, `Referenced path escapes repository root or cannot be validated safely: ${reference}`, relativePath, id);
      continue;
    }

    if (requireExists && !fs.existsSync(resolved)) {
      addError(issues, `${fieldCode}.missing`, `Referenced ${referenceLabel(fieldCode)} does not exist: ${reference}`, relativePath, id);
    }
  }
}

function referenceLabel(fieldCode: string): string {
  if (fieldCode.endsWith(".source_files")) {
    return "source file";
  }

  if (fieldCode.endsWith(".related_files")) {
    return "related file";
  }

  if (fieldCode.endsWith(".watched_files")) {
    return "watched file";
  }

  return "path";
}

function resolveRepoReference(repoRoot: string, reference: string): string | null {
  const normalizedReference = reference.replaceAll("\\", "/");
  try {
    return resolveContainedPath(repoRoot, normalizedReference).absolutePath;
  } catch {
    return null;
  }
}
