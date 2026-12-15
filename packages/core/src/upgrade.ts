import fs from "node:fs";
import path from "node:path";
import { loadConfig, renderConfigTemplate } from "./config";
import { buildAgentsMemoryContent, detectGeneratedWrapperPackageManager, wrapperTemplate } from "./init";
import { canonicalTargetIdentity, findRepoRoot, resolveRepoOutputPath, resolveRepoSiblingOutputPath } from "./repo";
import {
  canRefreshGeneratedFile,
  codexSkillReferenceFiles,
  commandPrefixForRepo,
  configuredRepoSkillTargets,
  inspectSkillTarget,
  installedMigrationAgent,
  isGeneratedAgentSkillFile,
  defaultSkillLocation,
  renderAgentSkill,
  sameGeneratedContent,
  skillPathForLocation,
  type AgentSkillKind,
  type AgentTarget
} from "./skills";
import type { AgentMemoryConfig, RepoInfo } from "./types";
import { inspectRepositoryWrapper, tryReadRepositoryWrapper } from "./wrapper";
import { mergeYamlMissingValues, parseYaml, setYamlTopLevelValue } from "./yaml";

export interface UpgradeOptions {
  cwd?: string;
  write: boolean;
  force: boolean;
}

export interface UpgradeAction {
  path: string;
  status: "created" | "skipped" | "updated" | "would_create" | "would_update";
  detail?: string;
}

export interface UpgradeResult {
  repo: RepoInfo;
  write: boolean;
  force: boolean;
  actions: UpgradeAction[];
  warnings: string[];
}

type ConfigSchema = true | { [key: string]: ConfigSchema };
type DeprecatedAliasWarningMode = "applied" | "planned" | "deferred";

const CONFIG_SCHEMA: ConfigSchema = {
  version: true,
  category_vocabulary: true,
  retrieval: { default_format_version: true },
  memory_root: true,
  database_path: true,
  memory_key: true,
  database_scope: true,
  claims: true,
  graphs: true,
  indexes: true,
  recipes: true,
  plans: true,
  profiles: true,
  waivers: true,
  agent_instructions: {
    path: true,
    paths: true
  },
  agent_skills: {
    codex: {
      enabled: true,
      path: true
    },
    generic: {
      enabled: true,
      path: true
    }
  },
  claim_sources: {
    allow: true,
    deny: true
  },
  git: {
    install_hooks: true,
    hooks: true
  },
  validation: {
    require_source_files: true,
    require_verification: true,
    reject_multi_claim_documents: true,
    require_unique_titles_within_system: true,
    require_claim_file_matches_id: true,
    max_claim_frontmatter_length: true,
    max_claim_section_length: true
  },
  context: {
    default_budget: true,
    default_depth: true,
    include_inferred_edges_by_default: true,
    recipe_match_limit: true,
    profile_trait_limit: true,
    plan_template_suggestion_limit: true,
    include_profile_traits: true,
    include_recipe_diagnostics: true,
    include_profile_diagnostics: true,
    include_inferred_edges: true
  }
};

const DEPRECATED_CONFIG_FIELDS = new Map<string, string>([
  ["context.include_inferred_edges", "Use context.include_inferred_edges_by_default instead."],
  ["agent_instructions.path", "Use agent_instructions.paths instead."]
]);

const AGENT_TARGETS = ["codex", "generic"] satisfies AgentTarget[];
const MEMORY_SCAFFOLD_DIRS = ["claims", "graph", "indexes", "recipes", "plans", "profiles", "waivers"];

export interface PlannedUpgradeWrite { path: string; content: string; mode?: number }
interface InternalUpgradeOptions extends UpgradeOptions { pending?: PlannedUpgradeWrite[]; defaultFormatVersion?: 1 | 2 }

/** Render the ordinary upgrade without mutating any files. Used by adoption preflight. */
export function prepareUpgrade(options: Omit<UpgradeOptions, "write"> & { defaultFormatVersion?: 1 | 2 }): { result: UpgradeResult; writes: PlannedUpgradeWrite[] } {
  const writes: PlannedUpgradeWrite[] = [];
  const result = executeUpgrade({ ...options, write: true, pending: writes });
  return { result, writes };
}

export function upgradeRepository(options: UpgradeOptions): UpgradeResult { return executeUpgrade(options); }

function writeUpgradeFile(options: InternalUpgradeOptions, target: string, content: string, mode?: number): void {
  if (options.pending) { options.pending.push({ path: target, content, mode }); return; }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  if (mode !== undefined) fs.chmodSync(target, mode);
}

function executeUpgrade(options: InternalUpgradeOptions): UpgradeResult {
  const repo = findRepoRoot(options.cwd);
  const actions: UpgradeAction[] = [];
  const warnings = [...repo.warnings];
  const loaded = loadConfig({ repoRoot: repo.root });
  const configPath = path.join(repo.root, "agent-memory.config.yaml");
  const rawConfig = fs.readFileSync(configPath, "utf8");
  const parsedConfig = parseYaml(rawConfig);
  const unknownConfigPaths = collectUnknownConfigPaths(parsedConfig);
  const preservesUnknownFields = unknownConfigPaths.length > 0 && !options.force;
  const aliasWarningMode: DeprecatedAliasWarningMode = preservesUnknownFields ? "deferred" : options.write ? "applied" : "planned";
  const config = applyDeprecatedConfigAliases(structuredClone(loaded.config), parsedConfig, warnings, aliasWarningMode);
  if (options.defaultFormatVersion !== undefined) config.retrieval = { default_format_version: options.defaultFormatVersion };
  preserveLegacySingleAgentSelection(repo.root, config, warnings);

  for (const unknownPath of unknownConfigPaths) {
    warnings.push(
      options.force
        ? `Unknown config field ${unknownPath} will be removed because --force was passed.`
        : `Unknown config field ${unknownPath} will be preserved while missing defaults are added.`
    );
  }

  upgradeConfigFile({
    repoRoot: repo.root,
    rawConfig,
    parsedConfig,
    config,
    hasUnknownFields: unknownConfigPaths.length > 0,
    options,
    actions
  });
  upgradeMemoryScaffold(repo.root, config, options, actions, warnings);
  const commandPrefix = upgradeMemoryWrapper(repo.root, config, options, actions, warnings);
  upgradeAgentInstructionsFile(repo.root, config, commandPrefix, options, actions, warnings);
  upgradeSkillFiles(repo.root, config, commandPrefix, options, actions, warnings);

  return {
    repo,
    write: options.write,
    force: options.force,
    actions,
    warnings
  };
}

function upgradeMemoryScaffold(
  repoRoot: string,
  config: AgentMemoryConfig,
  options: InternalUpgradeOptions,
  actions: UpgradeAction[],
  warnings: string[]
): void {
  for (const memoryDir of MEMORY_SCAFFOLD_DIRS) {
    const relativeGitkeepPath = memoryScaffoldGitkeepPath(repoRoot, config.memory_root, memoryDir);
    const absolutePath = tryResolveMemoryScaffoldPath(repoRoot, relativeGitkeepPath, actions, warnings);

    if (absolutePath === null) {
      continue;
    }

    const directoryPath = path.dirname(absolutePath);
    const displayPath = displayRepoPath(repoRoot, absolutePath);

    if (fs.existsSync(directoryPath) && !fs.statSync(directoryPath).isDirectory()) {
      warnings.push(`Memory scaffold path ${displayRepoPath(repoRoot, directoryPath)} is not a directory; skipping.`);
      actions.push({ path: displayPath, status: "skipped", detail: "parent path is not a directory" });
      continue;
    }

    if (fs.existsSync(absolutePath) || (fs.existsSync(directoryPath) && fs.readdirSync(directoryPath).length > 0)) {
      actions.push({ path: displayPath, status: "skipped", detail: "memory directory already exists" });
      continue;
    }

    if (options.write) {
      writeUpgradeFile(options, absolutePath, "");
      actions.push({ path: displayPath, status: "created", detail: "scaffolded memory directory" });
      continue;
    }

    actions.push({ path: displayPath, status: "would_create", detail: "scaffold memory directory" });
  }
}

function memoryScaffoldGitkeepPath(repoRoot: string, memoryRoot: string, memoryDir: string): string {
  const gitkeepPath = path.join(memoryRoot, memoryDir, ".gitkeep");
  return path.isAbsolute(memoryRoot) ? path.relative(repoRoot, gitkeepPath) : gitkeepPath;
}

function tryResolveMemoryScaffoldPath(
  repoRoot: string,
  relativeGitkeepPath: string,
  actions: UpgradeAction[],
  warnings: string[]
): string | null {
  try {
    return resolveRepoOutputPath(repoRoot, relativeGitkeepPath);
  } catch {
    warnings.push(`Memory scaffold path ${relativeGitkeepPath} escapes the repository root; skipping to avoid unintended writes.`);
    actions.push({ path: relativeGitkeepPath, status: "skipped", detail: "relative path escapes repository root" });
    return null;
  }
}

function upgradeMemoryWrapper(
  repoRoot: string,
  config: AgentMemoryConfig,
  options: InternalUpgradeOptions,
  actions: UpgradeAction[],
  warnings: string[]
): "agent-memory" | "bin/memory" {
  const relativePath = "bin/memory";
  const wrapper = inspectRepositoryWrapper(repoRoot);
  const absolutePath = wrapper.path;
  const existing = tryReadRepositoryWrapper(wrapper);

  if (wrapper.exists && existing === null) {
    warnings.push("bin/memory is not a readable regular file; skipping to avoid overwriting user content.");
    actions.push({ path: relativePath, status: "skipped", detail: "custom wrapper requires manual review" });
    return "agent-memory";
  }

  if (!wrapper.exists && config.database_scope === "global") {
    actions.push({ path: relativePath, status: "skipped", detail: "global CLI-first mode has no wrapper" });
    return "agent-memory";
  }

  const detectedPackageManager = existing === null ? null : detectGeneratedWrapperPackageManager(existing);

  if (existing !== null && detectedPackageManager === null) {
    warnings.push("bin/memory does not look generated; skipping to avoid overwriting user content.");
    actions.push({ path: relativePath, status: "skipped", detail: "custom wrapper requires manual review" });
    return commandPrefixForRepo(repoRoot);
  }

  const packageManager = detectedPackageManager ?? "npm";
  const next = wrapperTemplate(packageManager);

  if (existing === next) {
    if (!isExecutable(absolutePath)) {
      if (options.write) {
        if (options.pending) options.pending.push({ path: absolutePath, content: existing!, mode: 0o755 });
        else fs.chmodSync(absolutePath, 0o755);
        actions.push({ path: relativePath, status: "updated", detail: "made wrapper executable" });
        return "bin/memory";
      }

      actions.push({ path: relativePath, status: "would_update", detail: "make wrapper executable" });
      return "bin/memory";
    }

    actions.push({ path: relativePath, status: "skipped", detail: "already current" });
    return "bin/memory";
  }

  if (options.write) {
    writeUpgradeFile(options, absolutePath, next, 0o755);
    actions.push({
      path: relativePath,
      status: existing === null ? "created" : "updated",
      detail: existing === null ? "installed wrapper" : `refreshed ${packageManager} wrapper`
    });
    return "bin/memory";
  }

  actions.push({
    path: relativePath,
    status: existing === null ? "would_create" : "would_update",
    detail: existing === null ? "install wrapper" : `refresh ${packageManager} wrapper`
  });
  return "bin/memory";
}

function isExecutable(filePath: string): boolean {
  return (fs.statSync(filePath).mode & 0o111) !== 0;
}

function upgradeConfigFile(options: {
  repoRoot: string;
  rawConfig: string;
  parsedConfig: unknown;
  config: AgentMemoryConfig;
  hasUnknownFields: boolean;
  options: InternalUpgradeOptions;
  actions: UpgradeAction[];
}): void {
  const relativePath = "agent-memory.config.yaml";

  const renderedConfig = renderConfigTemplate(options.config);
  let nextConfig = options.hasUnknownFields && !options.options.force
    ? mergeYamlMissingValues(options.rawConfig, renderedConfig, deprecatedReplacementPaths(options.parsedConfig))
    : renderedConfig;
  if (options.options.defaultFormatVersion !== undefined) {
    const parsed = parseYaml(nextConfig) as Record<string, unknown>;
    nextConfig = setYamlTopLevelValue(nextConfig, "retrieval", {
      ...(isRecord(parsed.retrieval) ? parsed.retrieval : {}),
      default_format_version: options.options.defaultFormatVersion
    });
  }

  if (normalizeTrailingNewline(options.rawConfig) === nextConfig) {
    options.actions.push({ path: relativePath, status: "skipped", detail: "already current" });
    return;
  }

  if (options.options.write) {
    writeUpgradeFile(options.options, path.join(options.repoRoot, relativePath), nextConfig);
    options.actions.push({
      path: relativePath,
      status: "updated",
      detail: options.hasUnknownFields && !options.options.force
        ? "added missing defaults while preserving unknown config fields"
        : "refreshed comments and missing defaults"
    });
    return;
  }

  options.actions.push({
    path: relativePath,
    status: "would_update",
    detail: options.hasUnknownFields && !options.options.force
      ? "add missing defaults while preserving unknown config fields"
      : "refresh comments and missing defaults"
  });
}

function deprecatedReplacementPaths(parsedConfig: unknown): string[] {
  if (!isRecord(parsedConfig)) {
    return [];
  }

  const paths: string[] = [];
  const agentInstructions = parsedConfig.agent_instructions;
  if (isRecord(agentInstructions) && "path" in agentInstructions && !("paths" in agentInstructions)) {
    paths.push("agent_instructions.paths");
  }

  const context = parsedConfig.context;
  if (isRecord(context) && "include_inferred_edges" in context && !("include_inferred_edges_by_default" in context)) {
    paths.push("context.include_inferred_edges_by_default");
  }

  return paths;
}

function upgradeAgentInstructionsFile(
  repoRoot: string,
  config: AgentMemoryConfig,
  commandPrefix: "agent-memory" | "bin/memory",
  options: InternalUpgradeOptions,
  actions: UpgradeAction[],
  warnings: string[]
): void {
  for (const configuredPath of config.agent_instructions.paths) {
    upgradeOneAgentInstructionsFile(repoRoot, configuredPath, config, commandPrefix, options, actions, warnings);
  }
}

function upgradeOneAgentInstructionsFile(
  repoRoot: string,
  configuredPath: string,
  config: AgentMemoryConfig,
  commandPrefix: "agent-memory" | "bin/memory",
  options: InternalUpgradeOptions,
  actions: UpgradeAction[],
  warnings: string[]
): void {
  if (path.isAbsolute(configuredPath)) {
    warnings.push(`Agent instruction path ${configuredPath} must be repository-relative; skipping to avoid unintended writes.`);
    actions.push({ path: configuredPath, status: "skipped", detail: "absolute instruction path is not allowed" });
    return;
  }

  const absolutePath = tryResolveConfiguredPath(repoRoot, configuredPath);

  if (absolutePath === null) {
    warnings.push(`Agent instruction path ${configuredPath} escapes the repository root; skipping to avoid unintended writes.`);
    actions.push({ path: configuredPath, status: "skipped", detail: "relative path escapes repository root" });
    return;
  }

  const relativePath = displayRepoPath(repoRoot, absolutePath);

  if (fs.existsSync(absolutePath) && fs.statSync(absolutePath).isDirectory()) {
    warnings.push(`Agent instruction path ${configuredPath} is a directory; skipping.`);
    actions.push({ path: relativePath, status: "skipped", detail: "instruction path is a directory" });
    return;
  }

  const existing = fs.existsSync(absolutePath) ? fs.readFileSync(absolutePath, "utf8") : "";
  const update = buildAgentsMemoryContent(existing, config, commandPrefix);

  if (update.status === "skipped") {
    actions.push({ path: relativePath, status: "skipped", detail: update.detail });
    return;
  }

  if (options.write) {
    writeUpgradeFile(options, absolutePath, update.content);
    actions.push({ path: relativePath, status: update.status, detail: update.detail });
    return;
  }

  actions.push({ path: relativePath, status: update.status === "created" ? "would_create" : "would_update", detail: update.detail });
}

function upgradeSkillFiles(
  repoRoot: string,
  config: AgentMemoryConfig,
  commandPrefix: "agent-memory" | "bin/memory",
  options: InternalUpgradeOptions,
  actions: UpgradeAction[],
  warnings: string[]
): void {
  for (const agent of AGENT_TARGETS) {
    const skill = config.agent_skills[agent];

    if (!skill.enabled) {
      actions.push({ path: skill.path, status: "skipped", detail: `${agent} skill disabled in config` });
      continue;
    }

    const resolvedPath = resolveConfiguredSkillPath(repoRoot, skill.path, actions, warnings);

    if (!resolvedPath) {
      continue;
    }

    const { absolutePath, relativePath } = resolvedPath;
    const existing = readUpgradeSkillTarget(absolutePath, relativePath, actions, warnings);
    if (existing === undefined) continue;
    const next = renderAgentSkill({ agent, config, commandPrefix });

    if (sameGeneratedContent(existing, next)) {
      actions.push({ path: relativePath, status: "skipped", detail: "already current" });
      if (agent === "codex") {
        upgradeCodexSkillReferences(repoRoot, absolutePath, config, options, actions, warnings);
      }
      continue;
    }

    if (existing !== null && !options.force && !canRefreshGeneratedFile(existing, next)) {
      warnings.push(`Skill file ${relativePath} has local edits or was not generated by agent-memory for this agent and skill kind. Skipping to avoid overwriting user content.`);
      actions.push({ path: relativePath, status: "skipped", detail: "custom content requires --force" });
      continue;
    }

    if (options.write) {
      writeUpgradeFile(options, absolutePath, next);
      actions.push({ path: relativePath, status: existing === null ? "created" : "updated", detail: existing === null ? "installed skill" : "refreshed skill" });
      if (agent === "codex") {
        upgradeCodexSkillReferences(repoRoot, absolutePath, config, options, actions, warnings);
      }
      continue;
    }

    actions.push({
      path: relativePath,
      status: existing === null ? "would_create" : "would_update",
      detail: existing === null ? "install skill" : "refresh skill"
    });

    if (agent === "codex") {
      upgradeCodexSkillReferences(repoRoot, absolutePath, config, options, actions, warnings);
    }
  }

  upgradeInstalledMigrationSkills(repoRoot, config, commandPrefix, options, actions, warnings);
}

/**
 * Refresh a migration skill that was installed next to the repo skill with
 * `install-skill --kind migration`. Upgrade never installs one that is absent.
 */
function upgradeInstalledMigrationSkills(
  repoRoot: string,
  config: AgentMemoryConfig,
  commandPrefix: "agent-memory" | "bin/memory",
  options: InternalUpgradeOptions,
  actions: UpgradeAction[],
  warnings: string[]
): void {
  // A configured repository skill takes precedence over migration discovery,
  // including when the write pass just created it at a conventional migration path.
  const seen = configuredRepoSkillTargets(repoRoot, config);

  for (const agent of AGENT_TARGETS) {
    const skill = config.agent_skills[agent];

    if (!skill.enabled) {
      continue;
    }

    // A migration skill is either beside the repo skill (the Codex layout) or at the
    // standard location install-skill uses for this agent.
    const candidates: string[] = [];
    const repoSkillPath = tryResolveConfiguredPath(repoRoot, skill.path);

    if (repoSkillPath && path.basename(path.dirname(repoSkillPath)) === "repo-memory") {
      const sibling = tryResolveSiblingPath(repoRoot, repoSkillPath, "../repo-memory-migration/SKILL.md");

      if (sibling === null) {
        warnings.push(`Migration skill beside ${skill.path} escapes the repository root; skipping to avoid unintended writes.`);
      } else {
        candidates.push(sibling);
      }
    }

    const standard = tryResolveConfiguredPath(repoRoot, skillPathForLocation(agent, defaultSkillLocation(agent), "migration"));

    if (standard !== null) {
      candidates.push(standard);
    }

    for (const absolutePath of candidates) {
      if (!fs.existsSync(absolutePath)) continue;
      const identity = canonicalTargetIdentity(absolutePath);
      if (seen.has(identity)) continue;

      seen.add(identity);
      upgradeInstalledMigrationSkill(repoRoot, absolutePath, config, commandPrefix, options, actions, warnings);
    }
  }
}

function upgradeInstalledMigrationSkill(
  repoRoot: string,
  absolutePath: string,
  config: AgentMemoryConfig,
  commandPrefix: "agent-memory" | "bin/memory",
  options: InternalUpgradeOptions,
  actions: UpgradeAction[],
  warnings: string[]
): void {
  const relativePath = displayRepoPath(repoRoot, absolutePath);
  const existing = readUpgradeSkillTarget(absolutePath, relativePath, actions, warnings);
  if (existing === undefined || existing === null) return;
  if (!options.force && !isGeneratedAgentSkillFile(existing)) {
    warnings.push(`Skill file ${relativePath} has local edits or was not generated by agent-memory; skipping to avoid overwriting user content.`);
    actions.push({ path: relativePath, status: "skipped", detail: "custom content requires --force" });
    return;
  }

  // --location can place either agent's instructions in either directory.
  const agent = installedMigrationAgent(existing);
  if (!agent) {
    warnings.push(`Cannot identify the migration agent for ${relativePath}. Repeat install-skill with the intended --agent, --kind migration and --path.`);
    actions.push({ path: relativePath, status: "skipped", detail: "unknown migration agent" });
    return;
  }
  if (!config.agent_skills[agent].enabled) {
    actions.push({ path: relativePath, status: "skipped", detail: `${agent} skill disabled in config` });
    return;
  }

  const next = renderAgentSkill({ agent, kind: "migration", config, commandPrefix });
  if (sameGeneratedContent(existing, next)) {
    actions.push({ path: relativePath, status: "skipped", detail: "already current" });
  } else if (options.write) {
    writeUpgradeFile(options, absolutePath, next);
    actions.push({ path: relativePath, status: "updated", detail: "refreshed migration skill" });
  } else {
    actions.push({ path: relativePath, status: "would_update", detail: "refresh migration skill" });
  }

  if (agent === "codex") {
    upgradeCodexSkillReferences(repoRoot, absolutePath, config, options, actions, warnings, "migration");
  }
}

function preserveLegacySingleAgentSelection(repoRoot: string, config: AgentMemoryConfig, warnings: string[]): void {
  const enabledAgents = AGENT_TARGETS.filter((agent) => config.agent_skills[agent].enabled);

  if (enabledAgents.length !== AGENT_TARGETS.length) {
    return;
  }

  const resolvedPaths = enabledAgents.map((agent) => ({ agent, path: tryResolveConfiguredPath(repoRoot, config.agent_skills[agent].path) }));

  if (resolvedPaths.some((resolvedPath) => resolvedPath.path === null)) {
    return;
  }

  const existingAgents = resolvedPaths.filter((resolvedPath) => fs.existsSync(resolvedPath.path as string)).map((resolvedPath) => resolvedPath.agent);
  const missingAgents = resolvedPaths.filter((resolvedPath) => !fs.existsSync(resolvedPath.path as string)).map((resolvedPath) => resolvedPath.agent);

  if (existingAgents.length !== 1 || missingAgents.length !== 1) {
    return;
  }

  const existingAgent = existingAgents[0];
  const missingAgent = missingAgents[0];

  config.agent_skills[missingAgent].enabled = false;
  warnings.push(
    `Preserved legacy single-agent install: disabled ${missingAgent} skill because only the ${existingAgent} skill is installed.`
  );
}

function resolveConfiguredSkillPath(
  repoRoot: string,
  skillPath: string,
  actions: UpgradeAction[],
  warnings: string[]
): { absolutePath: string; relativePath: string } | null {
  const absolutePath = tryResolveConfiguredPath(repoRoot, skillPath);

  if (absolutePath === null) {
    warnings.push(`Skill path ${skillPath} escapes the repository root; skipping to avoid unintended writes.`);
    actions.push({ path: skillPath, status: "skipped", detail: "relative path escapes repository root" });
    return null;
  }

  return {
    absolutePath,
    relativePath: displayRepoPath(repoRoot, absolutePath)
  };
}

function tryResolveConfiguredPath(repoRoot: string, skillPath: string): string | null {
  try {
    return resolveRepoOutputPath(repoRoot, skillPath);
  } catch {
    return null;
  }
}

function tryResolveSiblingPath(repoRoot: string, absoluteBasePath: string, relativePath: string): string | null {
  try {
    return resolveRepoSiblingOutputPath(repoRoot, absoluteBasePath, relativePath);
  } catch {
    return null;
  }
}

/** Missing files can be installed. Blocked targets always stay untouched. */
function readUpgradeSkillTarget(
  absolutePath: string,
  relativePath: string,
  actions: UpgradeAction[],
  warnings: string[],
  reserved?: ReadonlySet<string>
): string | null | undefined {
  const target = inspectSkillTarget(absolutePath, reserved);
  if (!target.blocked) return target.existing;
  warnings.push(`Skipped ${relativePath} (${target.detail}). Move the conflicting entry or choose a different skill path.`);
  actions.push({ path: relativePath, status: "skipped", detail: target.detail });
  return undefined;
}

function upgradeCodexSkillReferences(
  repoRoot: string,
  absoluteSkillPath: string,
  config: AgentMemoryConfig,
  options: InternalUpgradeOptions,
  actions: UpgradeAction[],
  warnings: string[],
  kind: AgentSkillKind = "repo"
): void {
  const reserved = configuredRepoSkillTargets(repoRoot, config);
  for (const reference of codexSkillReferenceFiles(kind, config)) {
    const absolutePath = tryResolveSiblingPath(repoRoot, absoluteSkillPath, reference.path);

    if (absolutePath === null) {
      warnings.push(`Skill reference ${reference.path} beside ${displayRepoPath(repoRoot, absoluteSkillPath)} escapes the repository root; skipping to avoid unintended writes.`);
      actions.push({ path: reference.path, status: "skipped", detail: "relative path escapes repository root" });
      continue;
    }

    const relativePath = displayRepoPath(repoRoot, absolutePath);
    const existing = readUpgradeSkillTarget(absolutePath, relativePath, actions, warnings, reserved);
    if (existing === undefined) continue;

    if (sameGeneratedContent(existing, reference.content)) {
      actions.push({ path: relativePath, status: "skipped", detail: "already current" });
      continue;
    }

    if (existing !== null && !options.force && !canRefreshGeneratedFile(existing, reference.content)) {
      warnings.push(`Skill reference ${relativePath} has local edits or was not generated by agent-memory; skipping to avoid overwriting user content.`);
      actions.push({ path: relativePath, status: "skipped", detail: "custom content requires --force" });
      continue;
    }

    if (options.write) {
      writeUpgradeFile(options, absolutePath, reference.content);
      actions.push({
        path: relativePath,
        status: existing === null ? "created" : "updated",
        detail: existing === null ? "installed skill reference" : "refreshed skill reference"
      });
      continue;
    }

    actions.push({
      path: relativePath,
      status: existing === null ? "would_create" : "would_update",
      detail: existing === null ? "install skill reference" : "refresh skill reference"
    });
  }
}

function applyDeprecatedConfigAliases(
  config: AgentMemoryConfig,
  parsedConfig: unknown,
  warnings: string[],
  warningMode: DeprecatedAliasWarningMode
): AgentMemoryConfig {
  if (!isRecord(parsedConfig)) {
    return config;
  }

  const agentInstructions = parsedConfig.agent_instructions;

  if (isRecord(agentInstructions) && "path" in agentInstructions && !("paths" in agentInstructions)) {
    warnings.push(aliasMigrationWarning(warningMode, "agent_instructions.path", "agent_instructions.paths"));
  }

  const context = parsedConfig.context;

  if (!isRecord(context) || !("include_inferred_edges" in context)) {
    return config;
  }

  const deprecatedValue = context.include_inferred_edges;

  if (typeof deprecatedValue !== "boolean") {
    warnings.push("Deprecated config field context.include_inferred_edges is ignored because it is not a boolean.");
    return config;
  }

  if ("include_inferred_edges_by_default" in context) {
    warnings.push("Deprecated config field context.include_inferred_edges is ignored because context.include_inferred_edges_by_default is already set.");
    return config;
  }

  config.context.include_inferred_edges_by_default = deprecatedValue;
  warnings.push(aliasMigrationWarning(warningMode, "context.include_inferred_edges", "context.include_inferred_edges_by_default"));
  return config;
}

function aliasMigrationWarning(mode: DeprecatedAliasWarningMode, from: string, to: string): string {
  if (mode === "applied") {
    return `Deprecated config field ${from} was migrated to ${to}.`;
  }

  if (mode === "planned") {
    return `Deprecated config field ${from} would be migrated to ${to}.`;
  }

  return `Deprecated config field ${from} migration to ${to} was deferred because unknown config fields require manual review.`;
}

function collectUnknownConfigPaths(value: unknown): string[] {
  return collectUnknownPaths(value, CONFIG_SCHEMA).filter((configPath) => !DEPRECATED_CONFIG_FIELDS.has(configPath));
}

function collectUnknownPaths(value: unknown, schema: ConfigSchema, prefix = ""): string[] {
  if (schema === true || !isRecord(value)) {
    return [];
  }

  const unknown: string[] = [];

  for (const [key, childValue] of Object.entries(value)) {
    const childSchema = schema[key];
    const childPath = prefix ? `${prefix}.${key}` : key;

    if (!childSchema) {
      unknown.push(childPath);
      continue;
    }

    unknown.push(...collectUnknownPaths(childValue, childSchema, childPath));
  }

  return unknown;
}

function normalizeTrailingNewline(value: string): string {
  return value.endsWith("\n") ? value : `${value}\n`;
}

function displayRepoPath(repoRoot: string, absolutePath: string): string {
  const relativePath = path.relative(repoRoot, absolutePath);
  return relativePath.startsWith("..") || path.isAbsolute(relativePath) ? absolutePath : relativePath;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
