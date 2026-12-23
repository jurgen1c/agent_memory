import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { dispatch } from "../../packages/cli/src/router";
import { loadConfig } from "../../packages/core/src/config";
import { wrapperTemplate } from "../../packages/core/src/init";
import { useTemporaryDirectories } from "./temporary_directories";

const makeTempDirectory = useTemporaryDirectories();

describe("upgrade command", () => {
  test("dry-runs support file updates without writing files", async () => {
    const repoRoot = makeRepo(oldConfig());
    fs.writeFileSync(path.join(repoRoot, "AGENTS.md"), oldAgents());
    fs.mkdirSync(path.join(repoRoot, ".codex/skills/repo-memory"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md"), oldGeneratedSkill());
    const originalConfig = fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8");
    const originalAgents = fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8");

    const result = await dispatch(["upgrade"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("dry run");
    expect(result.stdout).toContain("would_update");
    expect(result.stdout).toContain("memory/plans/.gitkeep");
    expect(result.stdout).toContain("would_create");
    expect(fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8")).toBe(originalConfig);
    expect(fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8")).toBe(originalAgents);
    expect(fs.existsSync(path.join(repoRoot, "memory/plans/.gitkeep"))).toBe(false);
  });

  test("writes commented config defaults and refreshes managed support files", async () => {
    const repoRoot = makeRepo(oldConfig());
    fs.writeFileSync(path.join(repoRoot, "AGENTS.md"), oldAgents());
    fs.mkdirSync(path.join(repoRoot, ".codex/skills/repo-memory"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md"), oldGeneratedSkill());

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const configText = fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8");
    const agents = fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8");
    const skill = fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md"), "utf8");
    const claimsReference = fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/claims.md"), "utf8");
    const memoryWorthinessReference = fs.readFileSync(
      path.join(repoRoot, ".codex/skills/repo-memory/references/memory-worthiness.md"),
      "utf8"
    );
    const contextualReference = fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/contextual-workflows.md"), "utf8");
    const plansReference = fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/plans.md"), "utf8");
    const profilesReference = fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/profiles.md"), "utf8");
    const coverageReference = fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/coverage-and-validation.md"), "utf8");
    const delegationReference = fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/delegation.md"), "utf8");
    const loaded = loadConfig({ repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("upgrade applied");
    expect(configText).toContain("# Defaults for agent-memory context when command flags are omitted.");
    expect(configText).toContain("max_claim_frontmatter_length: 900");
    expect(configText).toContain("agent_instructions:");
    expect(configText).toContain("claim_sources:");
    expect(loaded.config.memory_root).toBe("memory");
    expect(loaded.config.validation.require_source_files).toBe(false);
    expect(loaded.config.context.default_budget).toBe("full");
    expect(agents).toContain("Keep local instructions.");
    expect(agents).toContain("### Agent-Memory-First Workflow");
    expect(agents).toContain("Use only `current` recipes as procedures");
    expect(agents).toContain("Independently review each command");
    expect(agents).not.toContain("follow their required claims, verification, and memory-update prompts");
    expect(agents).not.toContain("Old managed text");
    expect(fs.existsSync(path.join(repoRoot, "memory/recipes/.gitkeep"))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, "memory/plans/.gitkeep"))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, "memory/profiles/.gitkeep"))).toBe(true);
    expect(fs.readFileSync(path.join(repoRoot, "bin/memory"), "utf8")).toBe(wrapperTemplate("npm"));
    expect(skill).toContain("## Available Commands");
    expect(skill).toContain("memory audit --git-diff");
    expect(skill).toContain("memory/claims/**/*.md");
    expect(skill).toContain("memory/plans/**/*.yaml");
    expect(skill).toContain("`.agent-memory/plans` for local one-off plan runs");
    expect(skill).not.toContain("`cache/plans`");
    expect(skill).toContain("If context includes matched recipes");
    expect(skill).toContain("references/claims.md");
    expect(skill).toContain("references/memory-worthiness.md");
    expect(skill).toContain("references/contextual-workflows.md");
    expect(skill).toContain("references/delegation.md");
    expect(claimsReference).toContain("<!-- agent-memory:generated-reference repo-memory/claims.md -->");
    expect(memoryWorthinessReference).toContain("## Claim Threshold");
    expect(memoryWorthinessReference).toContain("Coverage Is Not Evidence of Worth");
    expect(contextualReference).toContain("<!-- agent-memory:generated-reference repo-memory/contextual-workflows.md -->");
    expect(contextualReference).toContain("Selected Profile Traits");
    expect(plansReference).toContain("# Plans (Deprecated)");
    expect(plansReference).toContain("create a recipe with ordered steps");
    expect(profilesReference).toContain("profiles match");
    expect(coverageReference).toContain("## Stale Review");
    expect(coverageReference).toContain("All Git subprocesses are bounded");
    expect(delegationReference).toContain("Subagent prompt contract");
  });

  test("refreshes an installed migration skill and never installs a missing one", async () => {
    const repoRoot = makeRepo(oldConfig());
    const migrationDir = path.join(repoRoot, ".codex/skills/repo-memory-migration");
    fs.mkdirSync(path.join(migrationDir, "references"), { recursive: true });
    fs.writeFileSync(path.join(migrationDir, "SKILL.md"), oldMigrationSkill());
    fs.writeFileSync(path.join(migrationDir, "references/reviewing-drafts.md"), "<!-- agent-memory:generated-reference repo-memory-migration/reviewing-drafts.md -->\nold\n");

    const dryRun = await dispatch(["upgrade"], { cwd: repoRoot });
    expect(dryRun.stdout).toContain("would_update  .codex/skills/repo-memory-migration/SKILL.md (refresh migration skill)");
    expect(dryRun.stdout).toContain("would_update  .codex/skills/repo-memory-migration/references/reviewing-drafts.md");

    await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    expect(fs.readFileSync(path.join(migrationDir, "SKILL.md"), "utf8")).toContain("# Repo Memory Migration Skill");
    expect(fs.readFileSync(path.join(migrationDir, "references/reviewing-drafts.md"), "utf8")).not.toContain("\nold\n");
    expect(fs.existsSync(path.join(migrationDir, "references/system-maps.md"))).toBe(true);
    expect((await dispatch(["upgrade"], { cwd: repoRoot })).stdout).not.toContain("would_");

    fs.writeFileSync(path.join(migrationDir, "SKILL.md"), "# Handwritten migration notes\n");
    const custom = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    expect(custom.stdout).toContain("repo-memory-migration/SKILL.md (custom content requires --force)");
    expect(fs.readFileSync(path.join(migrationDir, "SKILL.md"), "utf8")).toBe("# Handwritten migration notes\n");

    const withoutMigration = makeRepo(oldConfig());
    const fresh = await dispatch(["upgrade", "--write"], { cwd: withoutMigration });
    expect(fresh.stdout).not.toContain("repo-memory-migration");
    expect(fs.existsSync(path.join(withoutMigration, ".codex/skills/repo-memory-migration"))).toBe(false);
  });

  test("migration discovery reserves configured repo skills in both preview and write mode", async () => {
    const target = ".codex/skills/repo-memory-migration/SKILL.md";
    const cwd = makeRepo(oldConfig().replace(".codex/skills/repo-memory/SKILL.md", target));
    for (const [flags, expected] of [[[], "would_create"], [["--write"], "created"], [["--write", "--force"], "skipped"]] as const) {
      const result = await dispatch(["upgrade", ...flags, "--json"], { cwd });
      expect(result.exitCode).toBe(0);
      const actions = JSON.parse(result.stdout).actions.filter((action: { path: string }) => action.path === target);
      expect(actions).toHaveLength(1);
      expect(actions[0].status).toBe(expected);
      if (flags.length) {
        expect(fs.readFileSync(path.join(cwd, target), "utf8")).toContain("# Repo Memory Skill");
        expect(fs.existsSync(path.join(cwd, path.dirname(target), "references/migration-workflow.md"))).toBe(false);
      }
    }
  });

  test("migration references cannot overwrite a disabled repository skill through a directory alias", async () => {
    const cwd = makeRepo(oldConfig().replace("docs/agent-memory/AGENT_SKILL.md", "team/system-maps.md"));
    const directory = path.join(cwd, ".codex/skills/repo-memory-migration");
    fs.mkdirSync(directory, { recursive: true });
    fs.mkdirSync(path.join(cwd, "team"));
    fs.symlinkSync("../../../team", path.join(directory, "references"), "dir");
    expect((await dispatch(["install-skill", "--agent", "generic"], { cwd })).exitCode).toBe(0);
    const target = path.join(cwd, "team/system-maps.md");
    const original = fs.readFileSync(target, "utf8");
    fs.writeFileSync(path.join(directory, "SKILL.md"), oldMigrationSkill());
    for (const args of [
      ["upgrade", "--force"],
      ["upgrade", "--write", "--force"],
      ["install-skill", "--agent", "codex", "--kind", "migration", "--force"]
    ]) {
      const result = await dispatch([...args, "--json"], { cwd });
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout).actions).toContainEqual(expect.objectContaining({
        path: ".codex/skills/repo-memory-migration/references/system-maps.md",
        status: "skipped", detail: "configured repository skill"
      }));
      expect(fs.readFileSync(target, "utf8")).toBe(original);
    }
    expect(fs.existsSync(path.join(directory, "references/reviewing-drafts.md"))).toBe(true);
  });

  test.each(["SKILL.md", "references/system-maps.md"])("migration writes skip a hard link to a disabled repository skill at %s", async name => {
    const cwd = makeRepo(oldConfig());
    expect((await dispatch(["install-skill", "--agent", "generic"], { cwd })).exitCode).toBe(0);
    const original = path.join(cwd, "docs/agent-memory/AGENT_SKILL.md");
    const content = fs.readFileSync(original, "utf8");
    const directory = ".codex/skills/repo-memory-migration";
    const target = `${directory}/${name}`;
    fs.mkdirSync(path.dirname(path.join(cwd, target)), { recursive: true });
    if (name !== "SKILL.md") fs.writeFileSync(path.join(cwd, directory, "SKILL.md"), oldMigrationSkill());
    fs.linkSync(original, path.join(cwd, target));
    for (const args of [["upgrade"], ["upgrade", "--write"], ["install-skill", "--agent", "codex", "--kind", "migration"]]) {
      const result = await dispatch([...args, "--force", "--json"], { cwd });
      const json = JSON.parse(result.stdout);
      expect(json.actions).toContainEqual(expect.objectContaining({ path: target, status: "skipped", detail: "hard-linked file" }));
      expect(json.warnings).toContainEqual(expect.stringContaining(target));
      expect(fs.readFileSync(original, "utf8")).toBe(content);
      expect(fs.readFileSync(path.join(cwd, target), "utf8")).toBe(content);
    }
  });

  test.each(["SKILL.md", "references/system-maps.md"])("migration discovery skips a directory at %s", async (name) => {
    const cwd = makeRepo(oldConfig());
    const directory = ".codex/skills/repo-memory-migration";
    const target = `${directory}/${name}`;
    fs.mkdirSync(path.join(cwd, target), { recursive: true });
    if (name !== "SKILL.md") fs.writeFileSync(path.join(cwd, directory, "SKILL.md"), oldMigrationSkill());
    for (const flags of [[], ["--write"], ["--write", "--force"]]) {
      const result = await dispatch(["upgrade", ...flags, "--json"], { cwd });
      expect(result.exitCode).toBe(0);
      const json = JSON.parse(result.stdout);
      expect(json.actions).toContainEqual(expect.objectContaining({ path: target, status: "skipped", detail: "not a regular file" }));
      expect(json.warnings).toContainEqual(expect.stringContaining(target));
      expect(fs.statSync(path.join(cwd, target)).isDirectory()).toBe(true);
    }
  });

  test("a directory alias cannot redirect a migration refresh onto a repository skill", async () => {
    const cwd = makeRepo(oldConfig().replace(".codex/skills/repo-memory/SKILL.md", "team/SKILL.md"));
    fs.mkdirSync(path.join(cwd, "team"));
    fs.mkdirSync(path.join(cwd, ".codex/skills"), { recursive: true });
    fs.symlinkSync("../../team", path.join(cwd, ".codex/skills/repo-memory-migration"), "dir");
    expect((await dispatch(["upgrade", "--write"], { cwd })).exitCode).toBe(0);
    await expect(dispatch(["install-skill", "--agent", "codex", "--kind", "migration", "--refresh-legacy"], { cwd }))
      .rejects.toThrow("configured as a repository skill");
    expect(fs.readFileSync(path.join(cwd, "team/SKILL.md"), "utf8")).toContain("# Repo Memory Skill");
  });

  test("disabled repository skills reserve their targets through directory aliases", async () => {
    const cwd = makeRepo(oldConfig().replace("docs/agent-memory/AGENT_SKILL.md", "aliased/SKILL.md"));
    fs.mkdirSync(path.join(cwd, "team"));
    fs.symlinkSync("team", path.join(cwd, "aliased"), "dir");
    expect((await dispatch(["install-skill", "--agent", "generic"], { cwd })).exitCode).toBe(0);
    const file = path.join(cwd, "team/SKILL.md");
    const original = fs.readFileSync(file, "utf8");
    await expect(dispatch(["install-skill", "--agent", "codex", "--kind", "migration", "--path", "team/SKILL.md"], { cwd }))
      .rejects.toThrow("configured as a repository skill");
    expect(fs.readFileSync(file, "utf8")).toBe(original);
    expect(fs.existsSync(path.join(cwd, "team/references"))).toBe(false);
  });

  test.each([
    ["generic", ".codex", "# Repository Memory Migration Instructions"],
    ["codex", "docs/agent-memory", "# Repo Memory Migration Skill"]
  ])("preserves a %s migration skill in another agent's default location", async (agent, location, heading) => {
    const cwd = makeRepo(oldConfigWithBothAgentsEnabled());
    const args = ["install-skill", "--agent", agent, "--kind", "migration", "--location", location];
    expect((await dispatch(args, { cwd })).exitCode).toBe(0);
    const directory = path.join(cwd, location, "skills/repo-memory-migration");
    const file = path.join(directory, "SKILL.md");
    const reference = path.join(directory, "references/system-maps.md");
    if (agent === "codex") fs.unlinkSync(reference);

    // Upgrade installs the wrapper, so the migration commands need a real refresh.
    expect((await dispatch(["upgrade", "--write"], { cwd })).exitCode).toBe(0);
    const refreshed = fs.readFileSync(file, "utf8");
    expect(refreshed).toContain(heading);
    expect(refreshed).toContain("bin/memory migrate-docs");
    expect(fs.existsSync(reference)).toBe(agent === "codex");
    expect((await dispatch(["upgrade", "--write"], { cwd })).stdout).not.toContain("refreshed migration skill");
    expect((await dispatch(args, { cwd })).exitCode).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe(refreshed);
  });

  test("does not refresh a disabled agent's migration skill at an enabled agent's location", async () => {
    const cwd = makeRepo(oldConfig());
    const args = ["install-skill", "--agent", "generic", "--kind", "migration", "--location", ".codex"];
    expect((await dispatch(args, { cwd })).exitCode).toBe(0);
    const directory = path.join(cwd, ".codex/skills/repo-memory-migration");
    const file = path.join(directory, "SKILL.md");
    const original = fs.readFileSync(file, "utf8");
    const result = await dispatch(["upgrade", "--write"], { cwd });
    expect(result.stdout).toContain("repo-memory-migration/SKILL.md (generic skill disabled in config)");
    expect(fs.readFileSync(file, "utf8")).toBe(original);
    expect(fs.existsSync(path.join(directory, "references"))).toBe(false);
  });

  test("skips migration files with an unrecognized agent header", async () => {
    const cwd = makeRepo(oldConfigWithBothAgentsEnabled());
    const directory = path.join(cwd, ".codex/skills/repo-memory-migration");
    fs.mkdirSync(directory, { recursive: true });
    const content = "<!-- agent-memory:generated-skill repo-memory-migration -->\n# Unknown instructions\n";
    const file = path.join(directory, "SKILL.md");
    fs.writeFileSync(file, content);
    const result = await dispatch(["upgrade", "--write"], { cwd });
    expect(result.stdout).toContain("unknown migration agent");
    expect(fs.readFileSync(file, "utf8")).toBe(content);
    expect(fs.existsSync(path.join(directory, "references"))).toBe(false);
  });

  test("a blocked disabled Codex path does not prevent generic skill writes", async () => {
    const cwd = makeRepo(oldConfigWithBothAgentsEnabled().replace("enabled: true", "enabled: false"));
    const blocked = path.join(cwd, ".codex");
    fs.writeFileSync(blocked, "keep this file");
    const install = await dispatch(["install-skill", "--agent", "generic", "--kind", "migration"], { cwd });
    expect(install.exitCode).toBe(0);
    expect(fs.existsSync(path.join(cwd, "docs/agent-memory/skills/repo-memory-migration/SKILL.md"))).toBe(true);
    expect((await dispatch(["upgrade", "--write"], { cwd })).exitCode).toBe(0);
    expect(fs.existsSync(path.join(cwd, "docs/agent-memory/AGENT_SKILL.md"))).toBe(true);
    expect(fs.readFileSync(blocked, "utf8")).toBe("keep this file");
  });

  test("refreshes a generic migration skill at its install location", async () => {
    const repoRoot = makeTempDirectory("agent-memory-generic-migration-");
    expect((await dispatch(["init", "--yes", "--agent", "generic"], { cwd: repoRoot })).exitCode).toBe(0);
    expect((await dispatch(["install-skill", "--agent", "generic", "--kind", "migration"], { cwd: repoRoot })).exitCode).toBe(0);
    const migrationPath = path.join(repoRoot, "docs/agent-memory/skills/repo-memory-migration/SKILL.md");
    const current = fs.readFileSync(migrationPath, "utf8");
    fs.writeFileSync(migrationPath, oldMigrationSkill("Repository Memory Migration Instructions"));

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    expect(result.stdout).toContain("docs/agent-memory/skills/repo-memory-migration/SKILL.md (refreshed migration skill)");
    expect(fs.readFileSync(migrationPath, "utf8")).toBe(current);
  });

  test("a checkout named repo-memory cannot upgrade a neighboring migration skill", async () => {
    const parent = makeTempDirectory("agent-memory-siblings-");
    const cwd = path.join(parent, "repo-memory");
    const outside = path.join(parent, "repo-memory-migration");
    fs.mkdirSync(cwd);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(cwd, "agent-memory.config.yaml"), oldConfig().replace(".codex/skills/repo-memory/SKILL.md", "SKILL.md"));
    const planted = oldMigrationSkill();
    fs.writeFileSync(path.join(outside, "SKILL.md"), planted);

    const result = await dispatch(["upgrade", "--write"], { cwd });
    expect(result.exitCode).toBe(0);
    expect(fs.readFileSync(path.join(outside, "SKILL.md"), "utf8")).toBe(planted);
    expect(fs.existsSync(path.join(outside, "references"))).toBe(false);
    expect(result.stdout).toContain("Migration skill beside SKILL.md escapes the repository root");
  });

  test("does not follow a migration skill directory that is a symlink out of the repository", async () => {
    const repoRoot = makeRepo(oldConfig());
    const outside = makeTempDirectory("agent-memory-outside-");
    const planted = oldMigrationSkill();
    fs.writeFileSync(path.join(outside, "SKILL.md"), planted);
    fs.mkdirSync(path.join(repoRoot, ".codex/skills"), { recursive: true });
    fs.symlinkSync(outside, path.join(repoRoot, ".codex/skills/repo-memory-migration"));

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    expect(result.stdout).toContain("Migration skill beside .codex/skills/repo-memory/SKILL.md escapes the repository root");
    expect(fs.readFileSync(path.join(outside, "SKILL.md"), "utf8")).toBe(planted);
    expect(fs.existsSync(path.join(outside, "references"))).toBe(false);
  });

  test("preserves wrapper-less global CLI-first mode", async () => {
    const repoRoot = makeRepo(`version: 2
memory_root: memory
database_path: .agent-memory/memory.sqlite
memory_key: global-repository
database_scope: global
`);
    fs.writeFileSync(path.join(repoRoot, "AGENTS.md"), oldAgents());

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("global CLI-first mode has no wrapper");
    expect(fs.existsSync(path.join(repoRoot, "bin/memory"))).toBe(false);
    expect(fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8")).toContain("Run `agent-memory sync`.");
  });

  test("refreshes the configured instruction file instead of assuming AGENTS.md", async () => {
    const repoRoot = makeRepo(`${oldConfig()}
agent_instructions:
  path: CLAUDE.md
claim_sources:
  allow:
    - app/**
  deny:
    - app/generated/**
`);
    const instructionsPath = path.join(repoRoot, "CLAUDE.md");
    fs.writeFileSync(instructionsPath, "# Claude Instructions\n\nKeep Claude-specific guidance.\n");

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const instructions = fs.readFileSync(instructionsPath, "utf8");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("CLAUDE.md");
    expect(instructions).toContain("Keep Claude-specific guidance.");
    expect(instructions).toContain("### Memory-Worthiness Gate");
    expect(instructions).toContain("Allowed claim sources: `app/**`");
    expect(instructions).toContain("Denied claim sources: `app/generated/**`");
    expect(fs.existsSync(path.join(repoRoot, "AGENTS.md"))).toBe(false);
    expect(loadConfig({ repoRoot }).config.agent_instructions.paths).toEqual(["CLAUDE.md"]);
    expect(fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8")).toContain(
      "agent_instructions:\n  paths:\n    - CLAUDE.md"
    );
    expect(result.stdout).toContain("agent_instructions.path was migrated to agent_instructions.paths");
  });

  test("refreshes every configured instruction file", async () => {
    const repoRoot = makeRepo(`${oldConfig()}
agent_instructions:
  paths:
    - AGENTS.md
    - CLAUDE.md
`);
    fs.writeFileSync(path.join(repoRoot, "AGENTS.md"), "# Agents\n\nKeep shared guidance.\n");
    fs.writeFileSync(path.join(repoRoot, "CLAUDE.md"), "# Claude\n\nKeep Claude guidance.\n");

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8")).toContain("Keep shared guidance.");
    expect(fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8")).toContain("### Memory-Worthiness Gate");
    expect(fs.readFileSync(path.join(repoRoot, "CLAUDE.md"), "utf8")).toContain("Keep Claude guidance.");
    expect(fs.readFileSync(path.join(repoRoot, "CLAUDE.md"), "utf8")).toContain("### Memory-Worthiness Gate");
    expect(loadConfig({ repoRoot }).config.agent_instructions.paths).toEqual(["AGENTS.md", "CLAUDE.md"]);
  });

  test("does not add gitkeep files to populated memory directories", async () => {
    const repoRoot = makeRepo(oldConfig());
    fs.mkdirSync(path.join(repoRoot, "memory/plans"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, "memory/plans/example.yaml"), "id: plan_template.example\n");

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("memory/plans/.gitkeep");
    expect(result.stdout).toContain("memory directory already exists");
    expect(fs.existsSync(path.join(repoRoot, "memory/plans/.gitkeep"))).toBe(false);
    expect(fs.readFileSync(path.join(repoRoot, "memory/plans/example.yaml"), "utf8")).toBe("id: plan_template.example\n");
  });

  test("skips absolute memory scaffold paths outside the repository", async () => {
    const outsideRoot = makeTempDirectory("agent-memory-outside-memory-");
    const repoRoot = makeRepo(oldConfig().replace("memory_root: memory", `memory_root: ${outsideRoot}`));

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Memory scaffold path");
    expect(result.stdout).toContain("escapes the repository root");
    expect(fs.existsSync(path.join(outsideRoot, "plans/.gitkeep"))).toBe(false);
    expect(fs.existsSync(path.join(outsideRoot, "profiles/.gitkeep"))).toBe(false);
  });

  test("preserves custom skill references unless forced", async () => {
    const repoRoot = makeRepo(oldConfig());
    const skillPath = path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md");
    const customReferencePath = path.join(repoRoot, ".codex/skills/repo-memory/references/plans.md");
    fs.mkdirSync(path.dirname(customReferencePath), { recursive: true });
    fs.writeFileSync(skillPath, oldGeneratedSkill());
    fs.writeFileSync(customReferencePath, "# Custom plans reference\n");

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("has local edits or was not generated by agent-memory");
    expect(fs.readFileSync(customReferencePath, "utf8")).toBe("# Custom plans reference\n");

    const forced = await dispatch(["upgrade", "--write", "--force"], { cwd: repoRoot });
    expect(forced.exitCode).toBe(0);
    expect(fs.readFileSync(customReferencePath, "utf8")).toContain("<!-- agent-memory:generated-reference repo-memory/plans.md -->");
  });

  test("refreshes known generated wrappers while preserving their package manager fallback", async () => {
    const repoRoot = makeRepo(oldConfig());
    const wrapperPath = path.join(repoRoot, "bin/memory");
    fs.mkdirSync(path.dirname(wrapperPath), { recursive: true });
    fs.writeFileSync(wrapperPath, oldGeneratedWrapper("bun"));

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const wrapper = fs.readFileSync(wrapperPath, "utf8");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("refreshed bun wrapper");
    expect(wrapper).toBe(wrapperTemplate("bun"));
    expect(wrapper).toContain("bunx @jurgen1c/agent-memory-cli");
  });

  test("refreshes previously generated wrappers with an unbounded scoped fallback", async () => {
    const repoRoot = makeRepo(oldConfig());
    const wrapperPath = path.join(repoRoot, "bin/memory");
    fs.mkdirSync(path.dirname(wrapperPath), { recursive: true });
    fs.writeFileSync(wrapperPath, unboundedGeneratedWrapper("npm"));

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const wrapper = fs.readFileSync(wrapperPath, "utf8");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("refreshed npm wrapper");
    expect(wrapper).toBe(wrapperTemplate("npm"));
    expect(wrapper).toContain("AGENT_MEMORY_ALLOW_NPX");
  });

  test("refreshes generated wrappers with EOF whitespace drift", async () => {
    const repoRoot = makeRepo(oldConfig());
    const wrapperPath = path.join(repoRoot, "bin/memory");
    fs.mkdirSync(path.dirname(wrapperPath), { recursive: true });
    fs.writeFileSync(wrapperPath, wrapperTemplate("bun").trimEnd());

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("refreshed bun wrapper");
    expect(fs.readFileSync(wrapperPath, "utf8")).toBe(wrapperTemplate("bun"));
  });

  test("does not chmod current generated wrappers during dry runs", async () => {
    const repoRoot = makeRepo(oldConfig());
    const wrapperPath = path.join(repoRoot, "bin/memory");
    fs.mkdirSync(path.dirname(wrapperPath), { recursive: true });
    fs.writeFileSync(wrapperPath, wrapperTemplate("npm"));
    fs.chmodSync(wrapperPath, 0o644);

    const result = await dispatch(["upgrade"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("would_update");
    expect(result.stdout).toContain("make wrapper executable");
    expect(fs.statSync(wrapperPath).mode & 0o777).toBe(0o644);
  });

  test("chmods current generated wrappers when upgrade writes", async () => {
    const repoRoot = makeRepo(oldConfig());
    const wrapperPath = path.join(repoRoot, "bin/memory");
    fs.mkdirSync(path.dirname(wrapperPath), { recursive: true });
    fs.writeFileSync(wrapperPath, wrapperTemplate("npm"));
    fs.chmodSync(wrapperPath, 0o644);
    fs.utimesSync(wrapperPath, new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
    const modifiedAt = fs.statSync(wrapperPath).mtimeMs;

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("made wrapper executable");
    expect(fs.statSync(wrapperPath).mtimeMs).toBe(modifiedAt);
    expect(fs.statSync(wrapperPath).mode & 0o111).toBeGreaterThan(0);
  });

  test("skips custom wrappers during upgrade", async () => {
    const repoRoot = makeRepo(oldConfig());
    const wrapperPath = path.join(repoRoot, "bin/memory");
    fs.mkdirSync(path.dirname(wrapperPath), { recursive: true });
    fs.writeFileSync(wrapperPath, "#!/usr/bin/env bash\necho custom memory wrapper\n");

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("bin/memory does not look generated");
    expect(fs.readFileSync(wrapperPath, "utf8")).toBe("#!/usr/bin/env bash\necho custom memory wrapper\n");
  });

  test("preserves unreadable custom wrappers and renders a usable command prefix", async () => {
    const repoRoot = makeRepo(oldConfig());
    const wrapperPath = path.join(repoRoot, "bin/memory");
    fs.mkdirSync(path.dirname(wrapperPath), { recursive: true });
    fs.writeFileSync(wrapperPath, "#!/usr/bin/env bash\necho protected custom wrapper\n");
    fs.chmodSync(wrapperPath, 0o000);

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("bin/memory is not a readable regular file");
    expect(fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8")).toContain("agent-memory context --task");
    expect(fs.statSync(wrapperPath).mode & 0o777).toBe(0o000);
    fs.chmodSync(wrapperPath, 0o600);
    expect(fs.readFileSync(wrapperPath, "utf8")).toContain("protected custom wrapper");
  });

  test("is idempotent after writing the current support files", async () => {
    const repoRoot = makeRepo(oldConfig());
    fs.writeFileSync(path.join(repoRoot, "AGENTS.md"), oldAgents());
    fs.mkdirSync(path.join(repoRoot, ".codex/skills/repo-memory"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md"), oldGeneratedSkill());

    const first = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const configAfterFirst = fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8");
    const agentsAfterFirst = fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8");
    const skillAfterFirst = fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md"), "utf8");
    const referenceAfterFirst = fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/claims.md"), "utf8");
    const second = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(first.exitCode).toBe(0);
    expect(second.exitCode).toBe(0);
    expect(second.stdout).toContain("already current");
    expect(fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8")).toBe(configAfterFirst);
    expect(fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8")).toBe(agentsAfterFirst);
    expect(fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md"), "utf8")).toBe(skillAfterFirst);
    expect(fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/claims.md"), "utf8")).toBe(referenceAfterFirst);
  });

  test("supports JSON output for upgrade plans", async () => {
    const repoRoot = makeRepo(oldConfig());

    const result = await dispatch(["upgrade", "--json"], { cwd: repoRoot });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.write).toBe(false);
    expect(parsed.force).toBe(false);
    expect(parsed.repo.root).toBe(repoRoot);
    expect(
      parsed.actions.some(
        (action: { path: string; status: string }) => action.path === "agent-memory.config.yaml" && action.status === "would_update"
      )
    ).toBe(true);
  });

  test("migrates deprecated config aliases while preserving their values", async () => {
    const repoRoot = makeRepo(`
version: 1
context:
  include_inferred_edges: true
`);

    const dryRun = await dispatch(["upgrade"], { cwd: repoRoot });
    expect(dryRun.exitCode).toBe(0);
    expect(dryRun.stdout).toContain("Deprecated config field context.include_inferred_edges would be migrated");

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const configText = fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8");
    const loaded = loadConfig({ repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Deprecated config field context.include_inferred_edges was migrated");
    expect(loaded.config.context.include_inferred_edges_by_default).toBe(true);
    expect(configText).toContain("include_inferred_edges_by_default: true");
    expect(configText).not.toContain("include_inferred_edges: true");
  });

  test("defers deprecated alias migration warnings when unknown fields block config rewrite", async () => {
    const repoRoot = makeRepo(`
version: 1
custom_setting: true
context:
  include_inferred_edges: true
`);

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const configText = fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Unknown config field custom_setting");
    expect(result.stdout).toContain("Deprecated config field context.include_inferred_edges migration to context.include_inferred_edges_by_default was deferred");
    expect(result.stdout).not.toContain("Deprecated config field context.include_inferred_edges was migrated");
    expect(configText).toContain("custom_setting: true");
    expect(configText).toContain("include_inferred_edges: true");
    expect(configText).not.toContain("include_inferred_edges_by_default: true");
  });

  test("warns and keeps explicit replacement when deprecated config aliases are redundant", async () => {
    const repoRoot = makeRepo(`
version: 1
context:
  include_inferred_edges: true
  include_inferred_edges_by_default: false
`);

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const loaded = loadConfig({ repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Deprecated config field context.include_inferred_edges is ignored");
    expect(loaded.config.context.include_inferred_edges_by_default).toBe(false);
  });

  test("warns when deprecated config aliases have invalid values", async () => {
    const repoRoot = makeRepo(`
version: 1
context:
  include_inferred_edges: sometimes
`);

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const loaded = loadConfig({ repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Deprecated config field context.include_inferred_edges is ignored because it is not a boolean");
    expect(loaded.config.context.include_inferred_edges_by_default).toBe(false);
  });

  test("adds defaults while preserving unknown config fields in dry-run and write modes", async () => {
    const repoRoot = makeRepo(`${oldConfig()}\ncustom_setting: true\n`);
    const originalConfigText = fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8");

    const dryRun = await dispatch(["upgrade"], { cwd: repoRoot });
    expect(dryRun.exitCode).toBe(0);
    expect(dryRun.stdout).toContain("would_update");
    expect(dryRun.stdout).toContain("preserving unknown config fields");
    expect(fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8")).toBe(originalConfigText);

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const configText = fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Unknown config field custom_setting");
    expect(result.stdout).toContain("added missing defaults while preserving unknown config fields");
    expect(configText).toContain("custom_setting: true");
    expect(configText).toContain("max_claim_frontmatter_length");

    const forced = await dispatch(["upgrade", "--write", "--force"], { cwd: repoRoot });
    const forcedConfigText = fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8");

    expect(forced.exitCode).toBe(0);
    expect(forced.stdout).toContain("will be removed because --force was passed");
    expect(forcedConfigText).not.toContain("custom_setting: true");
    expect(forcedConfigText).toContain("max_claim_frontmatter_length");
  });

  test("preserves unknown fields when upgrading a version 2 global config", async () => {
    const repoRoot = makeRepo(`
version: 2
database_scope: global
memory_key: jurgen1c-agent-memory
future_global_option: retained
`);

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const configText = fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8");
    const config = loadConfig({ repoRoot }).config;

    expect(result.exitCode).toBe(0);
    expect(configText).toContain("future_global_option: retained");
    expect(configText).toContain("memory_root: docs/agent-memory");
    expect(config.database_scope).toBe("global");
    expect(config.memory_key).toBe("jurgen1c-agent-memory");
  });

  test("detects nested unknown config fields", async () => {
    const repoRoot = makeRepo(`
version: 1
validation:
  require_source_files: true
  future_rule: strict
`);

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const configText = fs.readFileSync(path.join(repoRoot, "agent-memory.config.yaml"), "utf8");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Unknown config field validation.future_rule");
    expect(configText).toContain("future_rule: strict");
  });

  test("skips disabled skills during upgrade", async () => {
    const repoRoot = makeRepo(oldConfig());

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("docs/agent-memory/AGENT_SKILL.md");
    expect(result.stdout).toContain("generic skill disabled in config");
    expect(fs.existsSync(path.join(repoRoot, "docs/agent-memory/AGENT_SKILL.md"))).toBe(false);
  });

  test("preserves legacy codex-only installs with both agent targets enabled", async () => {
    const repoRoot = makeRepo(oldConfigWithBothAgentsEnabled());
    const skillPath = path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md");
    fs.mkdirSync(path.dirname(skillPath), { recursive: true });
    fs.writeFileSync(skillPath, oldGeneratedSkill());

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const config = loadConfig({ repoRoot }).config;

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Preserved legacy single-agent install");
    expect(config.agent_skills.codex.enabled).toBe(true);
    expect(config.agent_skills.generic.enabled).toBe(false);
    expect(fs.existsSync(path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, ".codex/skills/repo-memory/references/claims.md"))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, "docs/agent-memory/AGENT_SKILL.md"))).toBe(false);
  });

  test("preserves legacy generic-only installs with both agent targets enabled", async () => {
    const repoRoot = makeRepo(oldConfigWithBothAgentsEnabled());
    const skillPath = path.join(repoRoot, "docs/agent-memory/AGENT_SKILL.md");
    fs.mkdirSync(path.dirname(skillPath), { recursive: true });
    fs.writeFileSync(skillPath, oldGeneratedSkill().replace("# Repo Memory Skill", "# Repository Memory Instructions"));

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    const config = loadConfig({ repoRoot }).config;

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Preserved legacy single-agent install");
    expect(config.agent_skills.codex.enabled).toBe(false);
    expect(config.agent_skills.generic.enabled).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md"))).toBe(false);
    expect(fs.existsSync(path.join(repoRoot, ".codex/skills/repo-memory/references/claims.md"))).toBe(false);
    expect(fs.existsSync(path.join(repoRoot, "docs/agent-memory/AGENT_SKILL.md"))).toBe(true);
  });

  test("skips custom skill files unless forced", async () => {
    const repoRoot = makeRepo(oldConfig());
    const skillPath = path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md");
    fs.mkdirSync(path.dirname(skillPath), { recursive: true });
    fs.writeFileSync(skillPath, "# Custom Skill\n\nDo not replace me.\n");

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("has local edits or was not generated by agent-memory");
    expect(fs.readFileSync(skillPath, "utf8")).toContain("Do not replace me.");

    const forced = await dispatch(["upgrade", "--write", "--force"], { cwd: repoRoot });

    expect(forced.exitCode).toBe(0);
    expect(fs.readFileSync(skillPath, "utf8")).toContain("This repository uses `agent-memory`");
  });

  test("does not treat unmarked skill-like content as generated", async () => {
    const repoRoot = makeRepo(oldConfig());
    const skillPath = path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md");
    const customSkill = `# Custom Repo Memory Skill

This repository uses \`agent-memory\`, but this file is hand-maintained.

## Available Commands

- custom
`;
    fs.mkdirSync(path.dirname(skillPath), { recursive: true });
    fs.writeFileSync(skillPath, customSkill);

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("has local edits or was not generated by agent-memory");
    expect(fs.readFileSync(skillPath, "utf8")).toBe(customSkill);
  });

  test("refreshes generated skill references and skips custom references unless forced", async () => {
    const repoRoot = makeRepo(oldConfig());
    const skillPath = path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md");
    const generatedReferencePath = path.join(repoRoot, ".codex/skills/repo-memory/references/claims.md");
    const customReferencePath = path.join(repoRoot, ".codex/skills/repo-memory/references/recipes.md");
    fs.mkdirSync(path.dirname(generatedReferencePath), { recursive: true });
    fs.writeFileSync(skillPath, oldGeneratedSkill());
    fs.writeFileSync(generatedReferencePath, "<!-- agent-memory:generated-reference repo-memory/claims.md -->\n# Old\n");
    fs.writeFileSync(customReferencePath, "# Custom Recipes\n");

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Skill reference .codex/skills/repo-memory/references/recipes.md has local edits or was not generated by agent-memory");
    expect(fs.readFileSync(generatedReferencePath, "utf8")).toContain("# Claims");
    expect(fs.readFileSync(customReferencePath, "utf8")).toBe("# Custom Recipes\n");

    const forced = await dispatch(["upgrade", "--write", "--force"], { cwd: repoRoot });

    expect(forced.exitCode).toBe(0);
    expect(fs.readFileSync(customReferencePath, "utf8")).toContain("<!-- agent-memory:generated-reference repo-memory/recipes.md -->");
  });

  test("skips relative configured skill paths that escape the repository", async () => {
    const repoRoot = makeRepo(oldConfig());
    const outsideRelativePath = `../${path.basename(repoRoot)}-outside-skill/SKILL.md`;
    const outsidePath = path.resolve(repoRoot, outsideRelativePath);
    fs.writeFileSync(
      path.join(repoRoot, "agent-memory.config.yaml"),
      oldConfig().replace("path: .codex/skills/repo-memory/SKILL.md", `path: ${outsideRelativePath}`)
    );

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(`Skill path ${outsideRelativePath} escapes the repository root`);
    expect(result.stdout).toContain("relative path escapes repository root");
    expect(fs.existsSync(outsidePath)).toBe(false);
  });

  test("can refresh configured absolute skill paths", async () => {
    const skillRoot = makeTempDirectory("agent-memory-absolute-skill-");
    const skillPath = path.join(skillRoot, "SKILL.md");
    const repoRoot = makeRepo(
      oldConfig().replace("path: .codex/skills/repo-memory/SKILL.md", `path: ${skillPath}`)
    );

    const result = await dispatch(["upgrade", "--write"], { cwd: repoRoot });

    expect(result.exitCode).toBe(0);
    expect(fs.existsSync(skillPath)).toBe(true);
    expect(fs.readFileSync(skillPath, "utf8")).toContain("This repository uses `agent-memory`");
    expect(fs.existsSync(path.join(skillRoot, "references/claims.md"))).toBe(true);
  });
});

function makeRepo(config: string): string {
  const repoRoot = makeTempDirectory("agent-memory-upgrade-");
  fs.writeFileSync(path.join(repoRoot, "agent-memory.config.yaml"), config.trimStart());
  return repoRoot;
}

function oldConfig(): string {
  return `
version: 1
memory_root: memory
database_path: cache/memory.sqlite

claims:
  - claims/**/*.md

graphs:
  - graph/**/*.yaml

indexes:
  - indexes/**/*.yaml

recipes:
  - recipes/**/*.yaml

waivers:
  - waivers/**/*.yaml

agent_skills:
  codex:
    enabled: true
    path: .codex/skills/repo-memory/SKILL.md
  generic:
    enabled: false
    path: docs/agent-memory/AGENT_SKILL.md

validation:
  require_source_files: false

context:
  default_budget: full
  default_depth: 2
  include_inferred_edges_by_default: true
`;
}

function oldConfigWithBothAgentsEnabled(): string {
  return oldConfig().replace("    enabled: false", "    enabled: true");
}

function oldAgents(): string {
  return `# Agent Instructions

Keep local instructions.

<!-- agent-memory:start -->
## Old managed text
<!-- agent-memory:end -->
`;
}

function oldMigrationSkill(title = "Repo Memory Migration Skill"): string {
  return `<!-- agent-memory:generated-skill repo-memory-migration -->
# ${title}

Old migration commands
`;
}

function oldGeneratedSkill(): string {
  return `<!-- agent-memory:generated-skill repo-memory -->
# Repo Memory Skill

This repository uses \`agent-memory\`.

## Available Commands

- old
`;
}

function oldGeneratedWrapper(packageManager: "npm" | "bun"): string {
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

function unboundedGeneratedWrapper(packageManager: "npm" | "bun"): string {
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
