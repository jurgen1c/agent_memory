import fs from "node:fs";
import path from "node:path";
import { renderClaimSourcePolicy } from "./claim_sources";
import { defaultConfig, loadConfig, renderConfigTemplate } from "./config";
import { AgentMemoryError } from "./errors";
import { resolveConfiguredPath } from "./files";
import { installMemoryHooks } from "./hooks";
import { deriveInitMemoryKey, deriveRepositoryIdentity } from "./memory_key";
import { findRepoRoot, normalizeRepoRelativeOutputPath, resolveRepoOutputPath } from "./repo";
import {
  commandPrefixForRepo,
  parseAgentTarget,
  renderAgentSkill,
  skillPathForLocation,
  writeCodexSkillReferences,
  type AgentTarget
} from "./skills";
import type { AgentMemoryConfig, RepoInfo } from "./types";
import { inspectRepositoryWrapper, tryReadRepositoryWrapper, type RepositoryWrapperStatus } from "./wrapper";
import { setYamlTopLevelValue } from "./yaml";

export type PackageManager = "npm" | "bun";

export interface InitOptions {
  cwd?: string;
  yes: boolean;
  force: boolean;
  packageManager: PackageManager;
  agents: AgentTarget[];
  installHooks: boolean;
  skillLocation?: string;
  instructionsFiles?: string[];
  local?: boolean;
  wrapper?: boolean;
  memoryKey?: string;
}

export interface InitAction {
  path: string;
  status: "created" | "skipped" | "updated" | "overwritten";
  detail?: string;
}

export interface InitResult {
  repo: RepoInfo;
  actions: InitAction[];
  warnings: string[];
  commandPrefix: "agent-memory" | "bin/memory";
}

export function initRepository(options: InitOptions): InitResult {
  const repo = findRepoRoot(options.cwd);
  const actions: InitAction[] = [];
  const warnings = [...repo.warnings];
  const existingConfigPath = path.join(repo.root, "agent-memory.config.yaml");
  const hasExistingConfig = fs.existsSync(existingConfigPath);
  const config = hasExistingConfig
    ? existingInitConfig(repo.root, options)
    : newInitConfig(repo.root, options);

  assertCompatibleInitStorageOptions(config, options, hasExistingConfig);

  const wrapper = inspectRepositoryWrapper(repo.root);
  const writesWrapper = Boolean(options.wrapper || options.local || config.database_scope === "local");
  assertCompatibleWrapperPath(wrapper, writesWrapper);
  const existingWrapper = tryReadRepositoryWrapper(wrapper);
  const generatedWrapperPackageManager =
    existingWrapper === null ? null : detectGeneratedWrapperPackageManager(existingWrapper);
  const willProvideUsableWrapper = Boolean(
    writesWrapper && (options.force || !wrapper.exists || generatedWrapperPackageManager !== null)
  );
  const commandPrefix = willProvideUsableWrapper ? "bin/memory" : commandPrefixForRepo(repo.root);
  const agents =
    options.agents.length > 0
      ? options.agents
      : (["codex", "generic"] satisfies AgentTarget[]).filter((agent) => config.agent_skills[agent].enabled);

  if (options.skillLocation && agents.length !== 1) {
    throw new AgentMemoryError("skillLocation requires exactly one agent target.");
  }

  if (options.agents.length > 0) {
    for (const agent of ["codex", "generic"] satisfies AgentTarget[]) {
      config.agent_skills[agent].enabled = agents.includes(agent);
    }
  }

  if (options.skillLocation) {
    for (const agent of agents) {
      config.agent_skills[agent].path = skillPathForLocation(agent, options.skillLocation);
      resolveRepoOutputPath(repo.root, config.agent_skills[agent].path);
    }
  }

  if (options.instructionsFiles && options.instructionsFiles.length > 0) {
    config.agent_instructions.paths = Array.from(
      new Set(options.instructionsFiles.map((instructionPath) => normalizeInstructionFilePath(repo.root, instructionPath)))
    );
  }

  ensureConfigFile(
    repo.root,
    config,
    options.force,
    Boolean(options.instructionsFiles && options.instructionsFiles.length > 0),
    actions
  );
  const memoryRoot = resolveConfiguredPath(repo.root, config.memory_root);
  writeFile(repo.root, path.join(memoryRoot, "README.md"), memoryReadmeTemplate(config), options.force, actions);
  for (const instructionPath of config.agent_instructions.paths) {
    ensureAgentInstructionsSection(repo.root, instructionPath, config, actions, commandPrefix);
  }

  for (const gitkeepPath of [
    "claims/.gitkeep",
    "graph/.gitkeep",
    "indexes/.gitkeep",
    "recipes/.gitkeep",
    "plans/.gitkeep",
    "profiles/.gitkeep",
    "waivers/.gitkeep"
  ]) {
    writeFile(repo.root, path.join(memoryRoot, gitkeepPath), "", options.force, actions);
  }

  if (writesWrapper) {
    writeExecutable(
      repo.root,
      "bin/memory",
      wrapperTemplate(options.packageManager),
      options.force,
      actions,
      generatedWrapperPackageManager,
      commandPrefix
    );
  }
  ensureGitignoreEntry(repo.root, ".agent-memory/", actions);

  if (agents.includes("codex")) {
    const skillAction = writeFile(
      repo.root,
      config.agent_skills.codex.path,
      renderAgentSkill({ agent: "codex", config, commandPrefix }),
      options.force,
      actions
    );
    if (skillAction.status !== "skipped") {
      writeCodexSkillReferences(
        repo.root,
        resolveOutputPath(repo.root, config.agent_skills.codex.path),
        "repo",
        options.force,
        actions,
        config
      );
    }
  }

  if (agents.includes("generic")) {
    writeFile(
      repo.root,
      config.agent_skills.generic.path,
      renderAgentSkill({ agent: "generic", config, commandPrefix }),
      options.force,
      actions
    );
  }

  if (options.installHooks) {
    const hookResult = installMemoryHooks({ cwd: repo.root, force: options.force, commandPrefix });
    actions.push(...hookResult.actions);
    warnings.push(...hookResult.warnings.filter((warning) => !warnings.includes(warning)));
  }

  return {
    repo,
    actions,
    warnings,
    commandPrefix
  };
}

function existingInitConfig(repoRoot: string, options: InitOptions): AgentMemoryConfig {
  let config: AgentMemoryConfig;
  try {
    config = structuredClone(loadConfig({ repoRoot }).config);
  } catch (error) {
    if (!options.force) throw error;
    return newInitConfig(repoRoot, options);
  }
  if (!options.force) return config;

  if (options.local) {
    config.database_scope = "local";
  } else if (options.memoryKey !== undefined) {
    deriveRepositoryIdentity(repoRoot);
    config.version = 2;
    config.database_scope = "global";
    config.memory_key = deriveInitMemoryKey({ repoRoot, explicitMemoryKey: options.memoryKey });
  }

  return config;
}

function newInitConfig(repoRoot: string, options: InitOptions): AgentMemoryConfig {
  const config = defaultConfig();
  config.retrieval = { default_format_version: 2 };

  if (options.local) {
    return config;
  }

  config.version = 2;
  config.database_scope = "global";
  deriveRepositoryIdentity(repoRoot);
  config.memory_key = deriveInitMemoryKey({ repoRoot, explicitMemoryKey: options.memoryKey });
  return config;
}

function assertCompatibleInitStorageOptions(
  config: AgentMemoryConfig,
  options: InitOptions,
  hasExistingConfig: boolean
): void {
  if (options.local && options.wrapper) {
    throw new AgentMemoryError("--local cannot be combined with --wrapper.", {
      details: ["Local compatibility mode already creates bin/memory; use --wrapper only with global storage."]
    });
  }

  if (options.local && options.memoryKey !== undefined) {
    throw new AgentMemoryError("--local cannot be combined with --memory-key.", {
      details: ["Local compatibility mode writes a version 1 config without global storage fields."]
    });
  }

  if (!hasExistingConfig || options.force) return;

  if (options.local && config.database_scope !== "local") {
    throw new AgentMemoryError("Existing config uses global database storage; --local requires --force to replace it.");
  }

  if (options.memoryKey !== undefined && options.memoryKey !== config.memory_key) {
    throw new AgentMemoryError("Existing config has a different memory_key; --memory-key requires --force to replace it.");
  }
}

function assertCompatibleWrapperPath(wrapper: RepositoryWrapperStatus, writesWrapper: boolean): void {
  if (!writesWrapper || !wrapper.exists || wrapper.isRegularFile) {
    return;
  }

  throw new AgentMemoryError("Wrapper path bin/memory is not a regular file.", {
    details: ["Move the existing path before initializing, or replace it with a wrapper file."]
  });
}

function writeFile(repoRoot: string, relativePath: string, content: string, force: boolean, actions: InitAction[]): InitAction {
  const absolutePath = resolveOutputPath(repoRoot, relativePath);
  const displayPath = displayOutputPath(repoRoot, absolutePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  const existedBefore = fs.existsSync(absolutePath);

  if (existedBefore && !force) {
    const action: InitAction = { path: displayPath, status: "skipped", detail: "already exists" };
    actions.push(action);
    return action;
  }

  fs.writeFileSync(absolutePath, content);
  const action: InitAction = { path: displayPath, status: existedBefore && force ? "overwritten" : "created" };
  actions.push(action);
  return action;
}

function ensureConfigFile(
  repoRoot: string,
  config: AgentMemoryConfig,
  force: boolean,
  updateInstructionPaths: boolean,
  actions: InitAction[]
): void {
  const relativePath = "agent-memory.config.yaml";
  const absolutePath = resolveOutputPath(repoRoot, relativePath);

  if (!fs.existsSync(absolutePath) || force) {
    writeFile(repoRoot, relativePath, renderConfigTemplate(config), force, actions);
    return;
  }

  if (!updateInstructionPaths) {
    actions.push({ path: relativePath, status: "skipped", detail: "already exists" });
    return;
  }

  const existing = fs.readFileSync(absolutePath, "utf8");
  const updated = setYamlTopLevelValue(existing, "agent_instructions", {
    paths: config.agent_instructions.paths
  });

  if (updated === existing) {
    actions.push({ path: relativePath, status: "skipped", detail: "instruction paths already configured" });
    return;
  }

  fs.writeFileSync(absolutePath, updated);
  actions.push({ path: relativePath, status: "updated", detail: "updated managed instruction paths" });
}

function writeExecutable(
  repoRoot: string,
  relativePath: string,
  content: string,
  force: boolean,
  actions: InitAction[],
  generatedWrapperPackageManager: PackageManager | null,
  commandPrefix: "agent-memory" | "bin/memory"
): void {
  const action = writeFile(repoRoot, relativePath, content, force, actions);
  const absolutePath = resolveOutputPath(repoRoot, relativePath);

  if (!fs.existsSync(absolutePath)) {
    return;
  }

  if (action.status === "skipped" && generatedWrapperPackageManager === null) {
    action.detail =
      commandPrefix === "bin/memory"
        ? "custom wrapper preserved; use --force to replace it"
        : "custom wrapper preserved; using agent-memory because the wrapper is not readable and executable; use --force to replace it";
    return;
  }

  fs.chmodSync(absolutePath, 0o755);
}

function resolveOutputPath(repoRoot: string, targetPath: string): string {
  return resolveRepoOutputPath(repoRoot, targetPath);
}

function displayOutputPath(repoRoot: string, absolutePath: string): string {
  const relativePath = path.relative(repoRoot, absolutePath);
  return relativePath.startsWith("..") || path.isAbsolute(relativePath) ? absolutePath : relativePath;
}

function ensureGitignoreEntry(repoRoot: string, entry: string, actions: InitAction[]): void {
  const relativePath = ".gitignore";
  const absolutePath = path.join(repoRoot, relativePath);
  const existing = fs.existsSync(absolutePath) ? fs.readFileSync(absolutePath, "utf8") : "";
  const lines = existing.split(/\r?\n/).map((line) => line.trim());

  if (lines.includes(entry)) {
    actions.push({ path: relativePath, status: "skipped", detail: `${entry} already ignored` });
    return;
  }

  const separator = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  const prefix = existing.length > 0 && !existing.endsWith("\n\n") ? "" : "";
  fs.writeFileSync(absolutePath, `${existing}${separator}${prefix}${entry}\n`);
  actions.push({ path: relativePath, status: existing.length > 0 ? "updated" : "created", detail: `added ${entry}` });
}

export function ensureAgentInstructionsSection(
  repoRoot: string,
  instructionPath: string,
  config: AgentMemoryConfig,
  actions: InitAction[],
  commandPrefix: "agent-memory" | "bin/memory" = "bin/memory"
): void {
  const relativePath = normalizeInstructionFilePath(repoRoot, instructionPath);
  const absolutePath = resolveOutputPath(repoRoot, relativePath);
  const existing = fs.existsSync(absolutePath) ? fs.readFileSync(absolutePath, "utf8") : "";
  const update = buildAgentsMemoryContent(existing, config, commandPrefix);

  if (update.status !== "skipped") {
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, update.content);
  }

  actions.push({ path: relativePath, status: update.status, detail: update.detail });
}

export function ensureAgentsMemorySection(repoRoot: string, actions: InitAction[]): void {
  ensureAgentInstructionsSection(repoRoot, "AGENTS.md", defaultConfig(), actions);
}

export function buildAgentsMemoryContent(
  existing: string,
  config: AgentMemoryConfig = defaultConfig(),
  commandPrefix: "agent-memory" | "bin/memory" = "bin/memory"
): { content: string; status: "created" | "skipped" | "updated"; detail: string } {
  const section = agentsMemorySection(config, commandPrefix);

  if (existing.includes(section)) {
    return { content: existing, status: "skipped", detail: "agent-memory section already present" };
  }

  const startMarker = "<!-- agent-memory:start -->";
  const endMarker = "<!-- agent-memory:end -->";
  const start = findStandaloneMarker(existing, startMarker);
  const end = findStandaloneMarker(existing, endMarker, start ? start.lineEnd : 0);

  if (start && end) {
    const before = trimTrailingNewlines(existing.slice(0, start.lineStart));
    const after = trimLeadingNewlines(existing.slice(end.lineEnd));
    const updated = [before, section, after].filter((part) => part.length > 0).join("\n\n");
    return { content: `${updated}\n`, status: "updated", detail: "refreshed agent-memory section" };
  }

  if (start) {
    const before = trimTrailingNewlines(existing.slice(0, start.lineStart));
    const updated = [before, section].filter((part) => part.length > 0).join("\n\n");
    return { content: `${updated}\n`, status: "updated", detail: "repaired agent-memory section" };
  }

  if (end) {
    const before = trimTrailingNewlines(existing.slice(0, end.lineStart));
    const after = trimLeadingNewlines(existing.slice(end.lineEnd));
    const cleaned = [before, after].filter((part) => part.length > 0).join("\n\n");
    const separator = cleaned.length > 0 ? "\n\n" : "";
    return { content: `${cleaned}${separator}${section}\n`, status: "updated", detail: "repaired agent-memory section" };
  }

  if (existing.length === 0) {
    return { content: `# Agent Instructions\n\n${section}\n`, status: "created", detail: "added agent-memory section" };
  }

  const separator = existing.endsWith("\n") ? "\n" : "\n\n";
  return { content: `${existing}${separator}${section}\n`, status: "updated", detail: "appended agent-memory section" };
}

function trimTrailingNewlines(value: string): string {
  return value.replace(/[\r\n]+$/, "");
}

function trimLeadingNewlines(value: string): string {
  return value.replace(/^[\r\n]+/, "");
}

function findStandaloneMarker(content: string, marker: string, fromIndex = 0): { lineStart: number; lineEnd: number } | null {
  let searchIndex = fromIndex;

  while (searchIndex < content.length) {
    const markerIndex = content.indexOf(marker, searchIndex);

    if (markerIndex < 0) {
      return null;
    }

    const lineStart = content.lastIndexOf("\n", markerIndex - 1) + 1;
    const lineBreak = content.indexOf("\n", markerIndex);
    const lineEnd = lineBreak >= 0 ? lineBreak + 1 : content.length;
    const lineContentEnd = lineBreak >= 0 ? lineBreak : content.length;

    if (content.slice(lineStart, lineContentEnd).trim() === marker) {
      return { lineStart, lineEnd };
    }

    searchIndex = markerIndex + marker.length;
  }

  return null;
}

function memoryReadmeTemplate(config: AgentMemoryConfig): string {
  const generatedStorage = config.database_scope === "global"
    ? "The SQLite cache is user-local global state resolved by `agent-memory`. Repository-local plan runs live in `.agent-memory/plans/`."
    : "Generated memory lives in `.agent-memory/`.";
  return `# Agent Memory

This repository uses \`agent-memory\` for durable agent-readable memory.

Canonical memory lives in:

- \`claims/**/*.md\`
- \`graph/**/*.yaml\`
- \`indexes/**/*.yaml\`
- \`recipes/**/*.yaml\`
- \`plans/**/*.yaml\`
- \`profiles/**/*.yaml\`

${generatedStorage} Generated state should not be committed.
`;
}

function agentsMemorySection(config: AgentMemoryConfig, commandPrefix: "agent-memory" | "bin/memory"): string {
  const memoryRoot = config.memory_root.replace(/[\\/]+$/, "");
  const generatedStorage = config.database_scope === "global"
    ? "The SQLite cache is user-local global state resolved at runtime by `agent-memory`. Repository-local plan runs and other checkout state live in `.agent-memory/`."
    : "Generated memory lives in `.agent-memory/`.";

  return `<!-- agent-memory:start -->
## Agent Memory Knowledge Base

Query, context, show and audit default to format ${config.retrieval?.default_format_version ?? 1} in this repository. Explicit \`--format-version 1\` or \`--format-version 2\` overrides the default. Recompile after changing the default; canonical claims remain unchanged.

Use the repo-memory skill or instruction file whenever it is available. This section is the repo-level fallback and requirement.

Durable repository knowledge lives in \`${memoryRoot}/\` and must stay versioned and reviewable. ${generatedStorage} Generated state must not be committed.

Memory artifacts:

- \`claims/\`: atomic behavior, rules, constraints, workflows, risks, decisions, and deprecations.
- \`graph/\`: relationships between claim IDs, including dependencies, constraints, conflicts, and replacements.
- \`indexes/\`: watched files, default queries, tags, and claim globs for discoverability.
- \`recipes/\`: repeatable implementation, debugging, release, or review workflows.
- \`plans/\`: reusable multi-stage workflow templates; local plan runs stay under \`.agent-memory/plans/\`.
- \`profiles/\`: small profile traits that shape retrieval, output, verification, risk lens, or scope.
- \`waivers/\`: reviewed exceptions for memory coverage checks.

### Agent-Memory-First Workflow

Before non-trivial work:

1. Run \`${commandPrefix} sync\`.
2. Run \`${commandPrefix} context --task "<task>"\`.
3. If files are known, run \`${commandPrefix} context --changed-files <file1> <file2>\`.
4. If working from a diff, run \`${commandPrefix} context --git-diff\`.
5. Use \`${commandPrefix} query\`, \`${commandPrefix} show\`, or \`${commandPrefix} system\` for precise claims, graph links, recipes, or watched-file context.
6. If context includes matched recipes, follow their required claims, verification, and memory-update prompts.
7. If context includes a plan stage, work that stage unless the user broadens scope.
8. If context includes profile traits, treat them as repo guidance below system, developer, user, and repository instruction-file guidance.

For non-trivial work, cite the relevant claim IDs, system IDs, and verification commands in plans or PR notes.

### Memory-Worthiness Gate

Search existing claims and recipes before creating new memory. Update or deprecate existing memory when it already owns the knowledge.

A new claim should normally satisfy at least four of these five tests:

1. Repository-specific: it is not generic engineering knowledge.
2. Future-relevant: a later task is likely to need it.
3. Durable: it should remain true beyond the current task or implementation moment.
4. Consequential: forgetting it could cause an incorrect change, meaningful risk, or repeated investigation.
5. Evidence-backed: code, tests, configuration, documentation, or another concrete source can verify it.

Choose the narrowest suitable artifact:

- Claim: one durable fact, rule, constraint, decision, risk, or lifecycle invariant.
- Recipe: a repeatable agent procedure with repository-specific steps, ordering, safeguards, or verification.
- Index: discoverability, file ownership, watched paths, routes, jobs, models, or search terms.
- Local plan run: one-off task execution state; do not commit it.
- Waiver: a reviewed, time-boxed exception where watched-file coverage intentionally does not require a memory update.
- No durable memory: formatting-only work, routine refactors, temporary debugging observations, generic best practices, or facts obvious from one local definition.

A claim tells future agents what is true or must remain true. A recipe tells future agents how to perform a recurring task safely. Do not create a claim merely because code changed or coverage reported a gap, and do not create placeholder memory to satisfy coverage.

\`${commandPrefix} new claim\` and \`${commandPrefix} new recipe\` create \`needs_review\` drafts. Claims start with low confidence. Replace every TODO, complete verification, and only then promote an artifact to \`current\`. Current claims or recipes containing TODO placeholders fail validation.

When claim verification succeeds, record the tested full Git commit object ID in \`last_verified_commit\`. Do not use a movable ref such as a branch or \`HEAD\`. Use \`confidence: verified\` only when that commit is present. Audit warns when supporting files changed after the recorded verification commit.

### Claim Source Policy

\`claim_sources.allow\` and \`claim_sources.deny\` in \`agent-memory.config.yaml\` control which repository files may be referenced by claims and which changed files participate in claim coverage. An empty allow list permits all repository paths; deny patterns always win.

${renderClaimSourcePolicy(config.claim_sources)}

Do not attach claims to denied paths indirectly through \`related_files\`. If a changed file is policy-excluded, leave it without a claim unless the policy itself should be changed.

After non-trivial work:

1. Update memory in the same change when durable repository knowledge changed. Check in order: decisions the user made or explained (record a \`decision\` claim with rationale and alternatives), repeatable procedures you followed (create or update a recipe), non-obvious constraints or risks you discovered (record a claim), and memory that turned out stale (update or deprecate it). A code change by itself is not a reason to write memory.
2. Use \`${commandPrefix} templates list\`, \`${commandPrefix} new claim\`, or \`${commandPrefix} new recipe\` instead of inventing artifact formats.
3. Run \`${commandPrefix} validate\` and \`${commandPrefix} sync\` before finishing changes that touch memory.
4. Run \`${commandPrefix} audit --git-diff\` before finishing when canonical memory files changed.

Update targets:

- Claims for decisions and their rationale, non-obvious constraints, risks, invariants, system boundaries, and auth rules; update existing claims the change made stale. Do not add claims that restate what one file does.
- Graphs for changed triggers, handoffs, constraints, replacements, conflicts, or causal links.
- Indexes for changed route/job/model discoverability, watched files, default queries, or tags.
- Recipes for new or changed repeatable workflows.
- Plan templates for reusable multi-stage workflows; finish or prune local plan runs instead of committing them.
- Profile traits for reusable retrieval/output/verification/risk/scope guidance.
- Waivers for intentional coverage exceptions with a reason and expiration.
<!-- agent-memory:end -->`;
}

function normalizeInstructionFilePath(repoRoot: string, instructionPath: string): string {
  if (instructionPath.trim().length === 0) {
    throw new AgentMemoryError("Agent instruction file must not be blank.", {
      details: ["Example: --instructions-file CLAUDE.md"]
    });
  }

  let normalizedPath: string;

  try {
    normalizedPath = normalizeRepoRelativeOutputPath(repoRoot, instructionPath);
  } catch (error) {
    throw new AgentMemoryError("Agent instruction file must be a repository-relative path inside the repository.", {
      details: ["Example: --instructions-file CLAUDE.md"],
      cause: error
    });
  }

  const absolutePath = resolveOutputPath(repoRoot, normalizedPath);

  if (fs.existsSync(absolutePath) && fs.statSync(absolutePath).isDirectory()) {
    throw new AgentMemoryError(`Agent instruction path points to a directory: ${normalizedPath}`, {
      details: ["Choose a repository-relative instruction file such as AGENTS.md or CLAUDE.md."]
    });
  }

  return normalizedPath;
}

export function wrapperTemplate(packageManager: PackageManager): string {
  const fallback = packageManager === "bun" ? "bunx @jurgen1c/agent-memory-cli" : "npx -y @jurgen1c/agent-memory-cli";

  return `#!/usr/bin/env bash
set -euo pipefail

if [ -n "\${AGENT_MEMORY_CLI:-}" ]; then
  exec "\${AGENT_MEMORY_CLI}" "$@"
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "\${SCRIPT_DIR}/.." && pwd)"
LOCAL_CLI="\${REPO_ROOT}/node_modules/.bin/agent-memory"

if [ -x "\${LOCAL_CLI}" ]; then
  exec "\${LOCAL_CLI}" "$@"
fi

if command -v agent-memory >/dev/null 2>&1; then
  exec agent-memory "$@"
fi

if [ ! -t 0 ] && [ "\${AGENT_MEMORY_ALLOW_NPX:-}" != "1" ]; then
  printf '%s\\n' \\
    "No installed agent-memory CLI was found in this non-interactive environment." \\
    "Install @jurgen1c/agent-memory-cli, set AGENT_MEMORY_CLI, or set AGENT_MEMORY_ALLOW_NPX=1 to permit the package-manager fallback." >&2
  exit 1
fi

exec ${fallback} "$@"
`;
}

export function detectGeneratedWrapperPackageManager(content: string): PackageManager | null {
  const normalized = normalizeWrapperContent(content);

  for (const packageManager of ["npm", "bun"] satisfies PackageManager[]) {
    if (normalized === normalizeWrapperContent(wrapperTemplate(packageManager))) {
      return packageManager;
    }

    if (normalized === normalizeWrapperContent(unboundedWrapperTemplate(packageManager))) {
      return packageManager;
    }

    if (normalized === normalizeWrapperContent(legacyWrapperTemplate(packageManager))) {
      return packageManager;
    }
  }

  return null;
}

function unboundedWrapperTemplate(packageManager: PackageManager): string {
  const fallback = packageManager === "bun" ? "bunx @jurgen1c/agent-memory-cli" : "npx -y @jurgen1c/agent-memory-cli";

  return `#!/usr/bin/env bash
set -euo pipefail

if [ -n "\${AGENT_MEMORY_CLI:-}" ]; then
  exec "\${AGENT_MEMORY_CLI}" "$@"
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "\${SCRIPT_DIR}/.." && pwd)"
LOCAL_CLI="\${REPO_ROOT}/node_modules/.bin/agent-memory"

if [ -x "\${LOCAL_CLI}" ]; then
  exec "\${LOCAL_CLI}" "$@"
fi

if command -v agent-memory >/dev/null 2>&1; then
  exec agent-memory "$@"
fi

exec ${fallback} "$@"
`;
}

function legacyWrapperTemplate(packageManager: PackageManager): string {
  const fallback = packageManager === "bun" ? "bunx agent-memory" : "npx agent-memory";

  return `#!/usr/bin/env bash
set -euo pipefail

if [ -n "\${AGENT_MEMORY_CLI:-}" ]; then
  exec "\${AGENT_MEMORY_CLI}" "$@"
fi

if command -v agent-memory >/dev/null 2>&1; then
  exec agent-memory "$@"
fi

exec ${fallback} "$@"
`;
}

function normalizeWrapperContent(content: string): string {
  return content.replace(/\r\n/g, "\n").trimEnd();
}

export function parseInitPackageManager(value: string): PackageManager {
  if (value === "npm" || value === "bun") {
    return value;
  }

  throw new AgentMemoryError(`Unsupported package manager: ${value}`, {
    details: ["Expected one of: npm, bun"]
  });
}

export function parseInitAgent(value: string): AgentTarget {
  return parseAgentTarget(value);
}
