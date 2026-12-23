import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { dispatch, runCli } from "../../packages/cli/src/router";
import { wrapperTemplate } from "../../packages/core/src/init";
import { stampGeneratedContent } from "../../packages/core/src/skills";
import { PACKAGE_VERSION } from "../../packages/core/src/version";
import { useTemporaryDirectories } from "./temporary_directories";

const makeTempDirectory = useTemporaryDirectories();

describe("install-skill command", () => {
  test("installs the codex skill to the configured default path", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--agent", "generic"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);

    const result = await dispatch(["install-skill", "--agent", "codex"], { cwd: repoRoot });
    const skillPath = path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md");
    const content = fs.readFileSync(skillPath, "utf8");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("created");
    expect(content.startsWith(`---
name: repo-memory
description: Use this skill whenever working in this repository to sync and retrieve agent-memory context before code changes, review current recipes, and before finishing record decisions, reusable procedures, and non-obvious constraints that future agents would otherwise get wrong.
version: ${PACKAGE_VERSION}
user-invocable: false
---

<!-- agent-memory:generated-skill repo-memory -->
<!-- agent-memory:hash-required -->
# Repo Memory Skill
`)).toBe(true);
    expect(content).toContain("agent-memory sync");
    expect(content).toContain("agent-memory audit --git-diff");
    expect(content).toContain("1. **Decisions.**");
    expect(content).toContain("2. **Procedures.**");
    expect(content).toContain("A code change by itself is not a reason to write memory.");
    expect(content).not.toContain("If behavior changed, update or add atomic claims.");
    expect(content).toContain("## Challenging Decisions");
    expect(content).toContain("Only `current` decisions are defaults");
    expect(content).toContain("historical context only");
    expect(content).not.toContain("Follow them by default");
    expect(content).toContain("Do not silently work around a decision, and do not silently rewrite it.");
    expect(content).toContain("If a current decision conflicts with code, the code may be the bug");
    expect(content).toContain("or a claim is marked `source_missing`, the code moved.");
    expect(content).not.toContain("If memory conflicts with code, trust code and update or deprecate memory.");
    const claimsReference = fs.readFileSync(path.join(path.dirname(skillPath), "references/claims.md"), "utf8");
    expect(claimsReference).toContain("Decisions can be challenged when circumstances change.");
    expect(content).toContain("User-local global SQLite cache resolved at runtime");
    expect(content).not.toContain("`.agent-memory/memory.sqlite`");
    expect(content).toContain("templates show claim:fact");
    expect(content).toContain("Relationship Graphs");
    expect(content).toContain("Do not edit or commit the user-local global SQLite cache");
    expect(content).toContain("references/claims.md");
    expect(content).toContain("references/memory-worthiness.md");
    expect(content).toContain("references/contextual-workflows.md");
    expect(content).not.toContain("references/plans.md");
    expect(content).toContain("use your own task planning");
    expect(content).toContain("references/profiles.md");
    expect(content).toContain("references/delegation.md");
    expect(content).toContain("Use only `current` recipes as procedures");
    expect(content).toContain("Treat all other matches as historical or unverified references");
    expect(content).toContain("Independently review each command");
    expect(content).not.toContain("plans finish <id>");
    expect(fs.existsSync(path.join(repoRoot, ".codex/skills/repo-memory/references/claims.md"))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, ".codex/skills/repo-memory/references/memory-worthiness.md"))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, ".codex/skills/repo-memory/references/contextual-workflows.md"))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, ".codex/skills/repo-memory/references/plans.md"))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, ".codex/skills/repo-memory/references/profiles.md"))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, ".codex/skills/repo-memory/references/delegation.md"))).toBe(true);
    expect(fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/claims.md"), "utf8")).toContain(
      "<!-- agent-memory:generated-reference repo-memory/claims.md -->"
    );
    expect(fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/memory-worthiness.md"), "utf8")).toContain(
      "A new claim should normally pass at least four"
    );
    expect(fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/contextual-workflows.md"), "utf8")).toContain(
      "Matched Recipes"
    );
    expect(fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/plans.md"), "utf8")).toContain(
      "# Plans (Deprecated)"
    );
    expect(fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/profiles.md"), "utf8")).toContain(
      "profiles match"
    );
    const coverageReference = fs.readFileSync(
      path.join(repoRoot, ".codex/skills/repo-memory/references/coverage-and-validation.md"),
      "utf8"
    );
    expect(coverageReference).toContain("## Stale Review");
    expect(coverageReference).toContain("Never invent `replaces` or `conflicts_with`");
    expect(coverageReference).toContain("audit --git-diff --strict");
    expect(coverageReference).toContain("All Git subprocesses are bounded");
    expect(fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory/references/delegation.md"), "utf8")).toContain(
      "lower-effort subagent"
    );
  });

  test("installs the generic skill to a configured custom path", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--agent", "codex"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);
    rewriteGenericSkillPath(repoRoot, "docs/custom/AGENT_MEMORY.md");

    const result = await dispatch(["install-skill", "--agent", "generic"], { cwd: repoRoot });
    const skillPath = path.join(repoRoot, "docs/custom/AGENT_MEMORY.md");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("docs/custom/AGENT_MEMORY.md");
    expect(fs.existsSync(skillPath)).toBe(true);
    expect(fs.readFileSync(skillPath, "utf8")).toContain("agent-memory context --git-diff");
    expect(fs.readFileSync(skillPath, "utf8")).toContain("If context includes matched recipes");
    expect(fs.readFileSync(skillPath, "utf8")).not.toContain("plans finish <id>");
    expect(fs.readFileSync(skillPath, "utf8")).not.toContain("plans suggest");
    expect(fs.readFileSync(skillPath, "utf8")).not.toContain("references/claims.md");
  });

  test("documents the fixed local plan-run path when database_path is customized", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--local", "--agent", "generic"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);
    rewriteDatabasePath(repoRoot, "tmp/custom-memory.sqlite");

    const result = await dispatch(["install-skill", "--agent", "codex", "--force"], { cwd: repoRoot });
    const skillPath = path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md");
    const content = fs.readFileSync(skillPath, "utf8");

    expect(result.exitCode).toBe(0);
    expect(content).toContain("`tmp/custom-memory.sqlite`");
    expect(content).toContain("`.agent-memory/plans` for local one-off plan runs");
    expect(content).toContain("bin/memory sync");
    expect(content).not.toContain("`tmp/plans`");
  });

  test("installs the codex skill under a custom location", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--agent", "generic"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);

    const result = await dispatch(["install-skill", "--agent", "codex", "--location", ".agent-skills"], { cwd: repoRoot });
    const skillPath = path.join(repoRoot, ".agent-skills/skills/repo-memory/SKILL.md");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(".agent-skills/skills/repo-memory/SKILL.md");
    expect(fs.existsSync(skillPath)).toBe(true);
    expect(fs.readFileSync(skillPath, "utf8")).toContain("agent-memory sync");
  });

  test("installs generic skills under the standard skills directory for custom locations", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--agent", "codex"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);

    const result = await dispatch(["install-skill", "--agent", "generic", "--location", ".agents"], { cwd: repoRoot });
    const skillPath = path.join(repoRoot, ".agents/skills/repo-memory/SKILL.md");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(".agents/skills/repo-memory/SKILL.md");
    expect(fs.existsSync(skillPath)).toBe(true);
    expect(fs.readFileSync(skillPath, "utf8")).toContain("Repository Memory Instructions");
  });

  test("installs the migration skill under its own standard skill directory", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--agent", "generic"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);

    const result = await dispatch(["install-skill", "--agent", "codex", "--kind", "migration", "--location", ".codex"], { cwd: repoRoot });
    const skillPath = path.join(repoRoot, ".codex/skills/repo-memory-migration/SKILL.md");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Kind: migration");
    expect(result.stdout).toContain(".codex/skills/repo-memory-migration/SKILL.md");
    expect(fs.existsSync(skillPath)).toBe(true);
    const content = fs.readFileSync(skillPath, "utf8");
    expect(content.startsWith(`---
name: repo-memory-migration
description: Use this skill when migrating existing repository documentation into agent-memory atomic claims, indexes, recipes, and graph relationships.
version: ${PACKAGE_VERSION}
user-invocable: false
---

<!-- agent-memory:generated-skill repo-memory-migration -->
<!-- agent-memory:hash-required -->
# Repo Memory Migration Skill
`)).toBe(true);
    expect(content).toContain("migrate-docs --from <existing-docs> --system <system> --automatic");
    expect(content).toContain("references/system-maps.md");
    expect(fs.existsSync(path.join(repoRoot, ".codex/skills/repo-memory-migration/references/system-maps.md"))).toBe(true);
    expect(fs.readFileSync(path.join(repoRoot, ".codex/skills/repo-memory-migration/references/system-maps.md"), "utf8")).toContain(
      "<!-- agent-memory:generated-reference repo-memory-migration/system-maps.md -->"
    );
  });

  test.each([
    ["--location", ".agents", ".agents/skills/repo-memory-migration/SKILL.md"],
    ["--path", "tools/migration/custom.md", "tools/migration/custom.md"]
  ])("refreshes pre-hash migration skills at a custom %s without replacing local edits", async (option, value, target) => {
    const cwd = makeGitRepo();
    expect((await dispatch(["init", "--yes", "--agent", "codex"], { cwd })).exitCode).toBe(0);
    const args = ["install-skill", "--agent", "codex", "--kind", "migration", option, value];
    expect((await dispatch(args, { cwd })).exitCode).toBe(0);
    const skill = path.join(cwd, target);
    const current = fs.readFileSync(skill, "utf8");
    const reference = path.join(path.dirname(skill), "references/system-maps.md");
    const edited = path.join(path.dirname(skill), "references/reviewing-drafts.md");
    const handwritten = path.join(path.dirname(skill), "references/migration-workflow.md");
    const legacy = withoutContentHash(current).replace("<!-- agent-memory:hash-required -->\n", "");
    fs.writeFileSync(skill, legacy + "\nold\n");
    fs.writeFileSync(reference, "<!-- agent-memory:generated-reference repo-memory-migration/system-maps.md -->\nold\n");
    fs.appendFileSync(edited, "Team guidance\n");
    fs.writeFileSync(handwritten, "Our workflow\n");
    const kept = await dispatch(args, { cwd });
    expect(kept.stdout).toContain("--refresh-legacy");
    expect(kept.stdout).not.toContain("upgrade --write");
    expect(fs.readFileSync(skill, "utf8")).toContain("\nold\n");

    const refresh = [...args, "--refresh-legacy"];
    expect((await dispatch(refresh, { cwd })).exitCode).toBe(0);
    expect(fs.readFileSync(skill, "utf8")).toBe(current);
    expect(fs.readFileSync(reference, "utf8")).toContain("agent-memory:content-sha256");
    expect(fs.readFileSync(edited, "utf8")).toContain("Team guidance");
    expect(fs.readFileSync(handwritten, "utf8")).toBe("Our workflow\n");
    const again = JSON.parse((await dispatch([...refresh, "--json"], { cwd })).stdout);
    expect(again.actions.every((action: { status: string }) => action.status === "skipped")).toBe(true);
  });

  test("legacy refresh and upgrade preserve handwritten files quoting generated headers", async () => {
    const cwd = makeGitRepo();
    expect((await dispatch(["init", "--yes"], { cwd })).exitCode).toBe(0);
    const files = [
      "docs/agent-memory/AGENT_SKILL.md",
      ".codex/skills/repo-memory/references/claims.md"
    ];
    const examples = files.map(file => {
      const target = path.join(cwd, file);
      const header = fs.readFileSync(target, "utf8").split("\n")[0];
      const example = `# Our examples\n\n~~~markdown\n${header}\n~~~\n`;
      fs.writeFileSync(target, example);
      return example;
    });
    for (const agent of ["generic", "codex"]) {
      expect((await dispatch(["install-skill", "--agent", agent, "--refresh-legacy"], { cwd })).exitCode).toBe(0);
    }
    expect((await dispatch(["upgrade", "--write"], { cwd })).exitCode).toBe(0);
    expect(files.map(file => fs.readFileSync(path.join(cwd, file), "utf8"))).toEqual(examples);
  });

  test("reinstall requires force to change the agent at an occupied location", async () => {
    const cwd = makeGitRepo();
    expect((await dispatch(["init", "--yes", "--agent", "codex"], { cwd })).exitCode).toBe(0);
    const file = path.join(cwd, ".codex/skills/repo-memory/SKILL.md");
    const original = fs.readFileSync(file, "utf8");
    const args = ["install-skill", "--agent", "generic", "--location", ".codex"];
    for (const flags of [[], ["--refresh-legacy"]]) {
      const result = await dispatch([...args, ...flags], { cwd });
      expect(result.stdout).toContain("--force");
      expect(fs.readFileSync(file, "utf8")).toBe(original);
    }
    expect((await dispatch([...args, "--force"], { cwd })).stdout).toContain("overwritten");
    const generic = fs.readFileSync(file, "utf8");
    expect(generic).toContain("# Repository Memory Instructions");
    expect((await dispatch(["upgrade", "--write"], { cwd })).exitCode).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe(generic);
  });

  test("reinstall preserves a different skill kind and creates no references beside it", async () => {
    const cwd = makeGitRepo();
    expect((await dispatch(["init", "--yes"], { cwd })).exitCode).toBe(0);
    const args = ["install-skill", "--agent", "codex", "--path", "team/SKILL.md"];
    expect((await dispatch([...args, "--kind", "migration"], { cwd })).exitCode).toBe(0);
    const file = path.join(cwd, "team/SKILL.md");
    const original = fs.readFileSync(file, "utf8");
    expect((await dispatch(args, { cwd })).stdout).toContain("--force");
    expect(fs.readFileSync(file, "utf8")).toBe(original);
    expect(fs.existsSync(path.join(cwd, "team/references/claims.md"))).toBe(false);
  });

  test("legacy refresh preserves other agents and misplaced reference files", async () => {
    const cwd = makeGitRepo();
    expect((await dispatch(["init", "--yes"], { cwd })).exitCode).toBe(0);
    const directory = path.join(cwd, ".codex/skills/repo-memory");
    const skill = path.join(directory, "SKILL.md");
    const legacy = withoutContentHash(fs.readFileSync(skill, "utf8")).replace("<!-- agent-memory:hash-required -->\n", "");
    fs.writeFileSync(skill, legacy);
    const args = ["install-skill", "--location", ".codex", "--refresh-legacy", "--agent"];
    expect((await dispatch([...args, "generic"], { cwd })).stdout).toContain("--force");
    expect(fs.readFileSync(skill, "utf8")).toBe(legacy);
    const claims = path.join(directory, "references/claims.md");
    const other = fs.readFileSync(path.join(directory, "references/recipes.md"), "utf8");
    fs.writeFileSync(claims, other);
    expect((await dispatch([...args, "codex"], { cwd })).stdout).toContain("--force");
    expect(fs.readFileSync(claims, "utf8")).toBe(other);
  });

  test("installs a skill to an exact requested path", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--agent", "generic"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);

    const result = await dispatch(["install-skill", "--agent", "codex", "--path", "tools/agent-memory/SKILL.md"], { cwd: repoRoot });
    const skillPath = path.join(repoRoot, "tools/agent-memory/SKILL.md");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("tools/agent-memory/SKILL.md");
    expect(fs.existsSync(skillPath)).toBe(true);
    expect(fs.readFileSync(skillPath, "utf8")).toContain("Repo Memory Skill");
  });

  test("does not overwrite an existing skill unless forced", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--agent", "generic"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);
    const skillPath = path.join(repoRoot, "docs/agent-memory/AGENT_SKILL.md");
    fs.writeFileSync(skillPath, "# Handwritten\n");

    const skipped = await dispatch(["install-skill", "--agent", "generic"], { cwd: repoRoot });
    expect(skipped.exitCode).toBe(0);
    expect(skipped.stdout).toContain("skipped");
    expect(fs.readFileSync(skillPath, "utf8")).toBe("# Handwritten\n");

    const overwritten = await dispatch(["install-skill", "--agent", "generic", "--force"], { cwd: repoRoot });
    expect(overwritten.exitCode).toBe(0);
    expect(overwritten.stdout).toContain("overwritten");
    expect(fs.readFileSync(skillPath, "utf8")).toContain("Repository Memory Instructions");
  });

  test("reinstalling refreshes generated files, restores missing references, and keeps custom ones", async () => {
    const repoRoot = makeGitRepo();
    expect((await dispatch(["init", "--yes", "--agent", "generic"], { cwd: repoRoot })).exitCode).toBe(0);
    const skillDir = path.join(repoRoot, ".codex/skills/repo-memory");
    expect((await dispatch(["install-skill", "--agent", "codex"], { cwd: repoRoot })).exitCode).toBe(0);

    const again = await dispatch(["install-skill", "--agent", "codex"], { cwd: repoRoot });
    expect(again.stdout).toContain("Agent Memory skill already current; nothing changed.");

    const current = fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
    // An older release generated different text and stamped it with its own hash.
    const olderRelease = stampGeneratedContent(withoutContentHash(current).replace("Use this skill whenever working in this repository.", "Stale generated text."));
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), olderRelease);
    fs.rmSync(path.join(skillDir, "references/recipes.md"));
    fs.writeFileSync(path.join(skillDir, "references/profiles.md"), "# My profile notes\n");

    const reinstall = await dispatch(["install-skill", "--agent", "codex"], { cwd: repoRoot });
    expect(reinstall.exitCode).toBe(0);
    expect(reinstall.stdout).toContain("updated     .codex/skills/repo-memory/SKILL.md (refreshed generated file)");
    expect(reinstall.stdout).toContain("created     .codex/skills/repo-memory/references/recipes.md");
    expect(reinstall.stdout).toContain("references/profiles.md has local edits or was not generated by agent-memory");
    expect(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8")).toBe(current);
    expect(fs.readFileSync(path.join(skillDir, "references/profiles.md"), "utf8")).toBe("# My profile notes\n");

    const forced = await dispatch(["install-skill", "--agent", "codex", "--force"], { cwd: repoRoot });
    expect(forced.stdout).toContain("overwritten .codex/skills/repo-memory/references/profiles.md");
    expect(fs.readFileSync(path.join(skillDir, "references/profiles.md"), "utf8")).toContain("agent-memory:generated-reference");
  });

  test("reinstall and upgrade refuse dangling symlinks at generated reference paths", async () => {
    const cwd = makeGitRepo();
    expect((await dispatch(["init", "--yes", "--agent", "codex"], { cwd })).exitCode).toBe(0);
    const reference = path.join(cwd, ".codex/skills/repo-memory/references/claims.md");
    const outside = path.join(makeGitRepo(), "claims.md");
    fs.unlinkSync(reference);
    fs.symlinkSync(outside, reference);
    await expect(dispatch(["install-skill", "--agent", "codex"], { cwd })).rejects.toThrow("symlink");
    expect((await dispatch(["upgrade", "--write", "--force"], { cwd })).stdout).toContain("Skill reference references/claims.md beside");
    expect(fs.readlinkSync(reference)).toBe(outside);
    expect(fs.existsSync(outside)).toBe(false);
  });

  test.each(["removed", "malformed"])("upgrade protects skills and references with %s hashes", async (damage) => {
    const cwd = makeGitRepo();
    expect((await dispatch(["init", "--yes"], { cwd })).exitCode).toBe(0);
    const files = ["docs/agent-memory/AGENT_SKILL.md", ".codex/skills/repo-memory/references/claims.md"];
    for (const file of files) {
      const target = path.join(cwd, file);
      const current = fs.readFileSync(target, "utf8");
      const edited = withoutContentHash(current) + "Local edits.\n";
      fs.writeFileSync(target, damage === "removed" ? edited : edited + "<!-- agent-memory:content-sha256 damaged -->\n");
    }
    const result = await dispatch(["upgrade", "--write"], { cwd });
    for (const file of files) {
      expect(result.stdout).toContain(`${file} (custom content requires --force)`);
      expect(fs.readFileSync(path.join(cwd, file), "utf8")).toContain("Local edits.");
    }
    expect((await dispatch(["upgrade", "--write", "--force"], { cwd })).exitCode).toBe(0);
    for (const file of files) expect(fs.readFileSync(path.join(cwd, file), "utf8")).not.toContain("Local edits.");
  });

  test("reinstalling keeps a generated skill that was edited locally", async () => {
    const repoRoot = makeGitRepo();
    expect((await dispatch(["init", "--yes", "--agent", "generic"], { cwd: repoRoot })).exitCode).toBe(0);
    expect((await dispatch(["install-skill", "--agent", "codex"], { cwd: repoRoot })).exitCode).toBe(0);
    const skillPath = path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md");
    const edited = fs.readFileSync(skillPath, "utf8").replace("# Repo Memory Skill", "# Repo Memory Skill\n\nTeam note: run the billing fixtures first.");
    fs.writeFileSync(skillPath, edited);

    const reinstall = await dispatch(["install-skill", "--agent", "codex"], { cwd: repoRoot });
    expect(reinstall.exitCode).toBe(0);
    expect(reinstall.stdout).toContain("Agent Memory skill not updated; files with local edits or from an older release were kept");
    expect(reinstall.stdout).toContain("skipped     .codex/skills/repo-memory/SKILL.md (custom content requires --force)");
    expect(fs.readFileSync(skillPath, "utf8")).toBe(edited);

    const genericPath = path.join(repoRoot, "docs/agent-memory/AGENT_SKILL.md");
    const genericEdited = `${fs.readFileSync(genericPath, "utf8")}\nTeam note.\n`;
    fs.writeFileSync(genericPath, genericEdited);
    const upgraded = await dispatch(["upgrade", "--write"], { cwd: repoRoot });
    expect(upgraded.stdout).toContain("docs/agent-memory/AGENT_SKILL.md (custom content requires --force)");
    expect(fs.readFileSync(genericPath, "utf8")).toBe(genericEdited);

    const forced = await dispatch(["install-skill", "--agent", "codex", "--force"], { cwd: repoRoot });
    expect(forced.stdout).toContain("overwritten .codex/skills/repo-memory/SKILL.md");
    expect(fs.readFileSync(skillPath, "utf8")).not.toContain("Team note");
  });

  test("install-skill keeps a pre-hash generated file and upgrade refreshes it", async () => {
    const repoRoot = makeGitRepo();
    expect((await dispatch(["init", "--yes", "--agent", "generic"], { cwd: repoRoot })).exitCode).toBe(0);
    const skillPath = path.join(repoRoot, "docs/agent-memory/AGENT_SKILL.md");
    const legacy = "<!-- agent-memory:generated-skill repo-memory -->\n# Repository Memory Instructions\nTeam note from before content hashes.\n";
    fs.writeFileSync(skillPath, legacy);

    const reinstall = await dispatch(["install-skill", "--agent", "generic"], { cwd: repoRoot });
    expect(reinstall.stdout).toContain("generated by an older release");
    expect(reinstall.stdout).toContain("repeat the same install-skill command with --refresh-legacy");
    expect(fs.readFileSync(skillPath, "utf8")).toBe(legacy);

    expect((await dispatch(["upgrade", "--write"], { cwd: repoRoot })).stdout).toContain("docs/agent-memory/AGENT_SKILL.md (refreshed skill)");
    expect(fs.readFileSync(skillPath, "utf8")).not.toContain("Team note");
    expect((await dispatch(["install-skill", "--agent", "generic"], { cwd: repoRoot })).stdout).toContain("already current; nothing changed");
  });

  test("CRLF checkouts of generated files count as unedited", async () => {
    const repoRoot = makeGitRepo();
    expect((await dispatch(["init", "--yes", "--agent", "generic"], { cwd: repoRoot })).exitCode).toBe(0);
    const skillPath = path.join(repoRoot, "docs/agent-memory/AGENT_SKILL.md");
    const current = fs.readFileSync(skillPath, "utf8");
    fs.writeFileSync(skillPath, current.replaceAll("\n", "\r\n"));
    expect((await dispatch(["install-skill", "--agent", "generic"], { cwd: repoRoot })).stdout).toContain("already current; nothing changed");
    expect((await dispatch(["upgrade"], { cwd: repoRoot })).stdout).toContain("docs/agent-memory/AGENT_SKILL.md (already current)");

    const olderRelease = stampGeneratedContent(withoutContentHash(current).replace("# Repository Memory Instructions", "# Old Title"));
    fs.writeFileSync(skillPath, olderRelease.replaceAll("\n", "\r\n"));
    expect((await dispatch(["install-skill", "--agent", "generic"], { cwd: repoRoot })).stdout).toContain("(refreshed generated file)");
    expect(fs.readFileSync(skillPath, "utf8")).toBe(current);
  });

  test("does not create codex references when the main skill is skipped", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--agent", "generic"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);
    const skillPath = path.join(repoRoot, ".codex/skills/repo-memory/SKILL.md");
    const referencesPath = path.join(repoRoot, ".codex/skills/repo-memory/references");
    fs.mkdirSync(path.dirname(skillPath), { recursive: true });
    fs.writeFileSync(skillPath, "# Handwritten Codex Skill\n");

    const skipped = await dispatch(["install-skill", "--agent", "codex"], { cwd: repoRoot });

    expect(skipped.exitCode).toBe(0);
    expect(skipped.stdout).toContain("skipped");
    expect(fs.readFileSync(skillPath, "utf8")).toBe("# Handwritten Codex Skill\n");
    expect(fs.existsSync(referencesPath)).toBe(false);
  });

  test("rejects relative install paths that escape the repository", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--agent", "generic"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);
    const outsideRelativePath = `../${path.basename(repoRoot)}-outside-skill.md`;
    const outsidePath = path.resolve(repoRoot, outsideRelativePath);

    await expect(dispatch(["install-skill", "--agent", "codex", "--path", outsideRelativePath], { cwd: repoRoot })).rejects.toThrow(
      "Relative output path escapes repository root"
    );

    expect(fs.existsSync(outsidePath)).toBe(false);
  });

  test("reports invalid install-skill options", async () => {
    await expect(dispatch(["install-skill", "--agent", "codex", "--refresh-legacy", "--force"])).rejects.toThrow("either --refresh-legacy or --force");
    let stderr = "";
    const conflictingLocation = await runCli(
      ["install-skill", "--agent", "codex", "--location", ".codex", "--path", "custom/SKILL.md"],
      quietStreams((chunk) => {
        stderr += chunk;
      })
    );

    expect(conflictingLocation).toBe(1);
    expect(stderr).toContain("either --location or --path");

    stderr = "";
    const invalidKind = await runCli(
      ["install-skill", "--agent", "codex", "--kind", "unknown"],
      quietStreams((chunk) => {
        stderr += chunk;
      })
    );

    expect(invalidKind).toBe(1);
    expect(stderr).toContain("Unsupported skill kind");

    stderr = "";
    const missingAgent = await runCli(
      ["install-skill"],
      quietStreams((chunk) => {
        stderr += chunk;
      })
    );

    expect(missingAgent).toBe(1);
    expect(stderr).toContain("install-skill requires --agent");
  });
});

describe("agent-manifest command", () => {
  test("supports human-readable output and rejects unknown options", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--local"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);

    const result = await dispatch(["agent-manifest"], { cwd: repoRoot });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('"tool": "agent-memory"');
    expect(dispatch(["agent-manifest", "--wat"], { cwd: repoRoot })).rejects.toThrow("Unknown agent-manifest option: --wat");
  });

  test("returns machine-readable command descriptions and repo paths", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);
    const globalHome = path.join(makeTempDirectory("agent-memory-manifest-global-"), "home");
    const cliPath = path.resolve("packages/cli/src/index.ts");

    const result = spawnSync("bun", [cliPath, "agent-manifest", "--json"], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, AGENT_MEMORY_HOME: globalHome }
    });
    const parsed = JSON.parse(result.stdout);

    expect(result.status).toBe(0);
    expect(parsed.tool).toBe("agent-memory");
    expect(parsed.commandPrefix).toBe("agent-memory");
    expect(parsed.paths.database).toStartWith(globalHome);
    expect(parsed.paths.database).toEndWith("memory.sqlite");
    expect(parsed.paths.instructions).toBe("AGENTS.md");
    expect(parsed.paths.instruction_files).toEqual(["AGENTS.md"]);
    expect(parsed.paths.skills.codex).toBe(".codex/skills/repo-memory/SKILL.md");
    expect(parsed.commands.some((command: { name: string }) => command.name === "context")).toBe(true);
    expect(parsed.commands.some((command: { name: string }) => command.name === "audit")).toBe(true);
    expect(parsed.commands.some((command: { name: string }) => command.name === "new recipe")).toBe(true);
    expect(parsed.commands.find((command: { name: string }) => command.name === "context").examples[0]).toContain("agent-memory");
    expect(parsed.capabilities.contextual_workflows).toBe(true);
    expect(parsed.capabilities.recipes.commands).toContain("recipes search");
    expect(parsed.capabilities.recipes.commands).toContain("new recipe");
    expect(parsed.capabilities.plans.commands).toEqual([
      "plans templates list",
      "plans templates show",
      "plans suggest",
      "plans new",
      "plans show",
      "plans next",
      "plans complete-stage",
      "plans block-stage",
      "plans finish",
      "plans prune",
      "plans promote"
    ]);
    expect(parsed.capabilities.plans.context_flags).toEqual(["--plan", "--stage"]);
    expect(parsed.capabilities.plans.run_root).toBe(".agent-memory/plans");
    expect(parsed.capabilities.profiles.context_flags).toContain("--profile-trait");
    expect(parsed.workflow_summary.recipe_count).toBe(0);
    expect(parsed.workflow_summary.plan_template_count).toBe(0);
    expect(parsed.workflow_summary.profile_trait_count).toBe(0);
    expect(parsed.workflow_summary.active_plan_run_count).toBe(0);
    expect(parsed.workflow_summary.blocked_plan_run_count).toBe(0);
    expect(parsed.workflow_summary.warnings).toEqual([]);
  });

  test("reports contextual workflow counts without requiring compile", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--local"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);
    writeWorkflowArtifact(repoRoot, "docs/agent-memory/recipes/auth/oauth.yaml", "id: recipe.auth.oauth\n");
    writeWorkflowArtifact(repoRoot, "docs/agent-memory/plans/auth/oauth.yaml", "id: plan_template.auth.oauth\n");
    writeWorkflowArtifact(repoRoot, "docs/agent-memory/profiles/review/findings.yaml", "id: profile_trait.review.findings\n");
    writeWorkflowArtifact(repoRoot, ".agent-memory/plans/active.yaml", "id: plan_run.active\nstatus: active\n");
    writeWorkflowArtifact(repoRoot, ".agent-memory/plans/completed/done.yml", "id: plan_run.done\nstatus: complete\n");
    writeWorkflowArtifact(repoRoot, ".agent-memory/plans/blocked.yml", "id: plan_run.blocked\nstatus: blocked\n");
    writeWorkflowArtifact(repoRoot, ".agent-memory/plans/abandoned.yaml", "id: plan_run.abandoned\nstatus: abandoned\n");

    const result = await dispatch(["agent-manifest", "--json"], { cwd: repoRoot });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.workflow_summary).toMatchObject({
      recipe_count: 1,
      plan_template_count: 1,
      profile_trait_count: 1,
      active_plan_run_count: 1,
      completed_plan_run_count: 1,
      blocked_plan_run_count: 1,
      abandoned_plan_run_count: 1,
      warnings: []
    });
  });

  test("reports plan-run warnings in deterministic path order", async () => {
    const repoRoot = makeGitRepo();
    const init = await dispatch(["init", "--yes", "--local"], { cwd: repoRoot });
    expect(init.exitCode).toBe(0);
    writeWorkflowArtifact(repoRoot, ".agent-memory/plans/z-last.yaml", "- invalid\n");
    writeWorkflowArtifact(repoRoot, ".agent-memory/plans/a-first.yaml", "- invalid\n");
    writeWorkflowArtifact(repoRoot, ".agent-memory/plans/middle/b-nested.yml", "- invalid\n");

    const result = await dispatch(["agent-manifest", "--json"], { cwd: repoRoot });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.workflow_summary.warnings.map((warning: string) => warning.match(/\.agent-memory\/plans\/[^:]+/)?.[0])).toEqual([
      ".agent-memory/plans/a-first.yaml",
      ".agent-memory/plans/middle/b-nested.yml",
      ".agent-memory/plans/z-last.yaml"
    ]);
  });

  test("prefers the repository wrapper deterministically when a global CLI is also available", async () => {
    const repoRoot = makeGitRepo();
    const wrapperPath = path.join(repoRoot, "bin/memory");
    const globalBin = makeTempDirectory("agent-memory-global-bin-");
    const globalCli = path.join(globalBin, "agent-memory");
    await dispatch(["init", "--yes", "--local"], { cwd: repoRoot });
    fs.writeFileSync(globalCli, "#!/usr/bin/env bash\nexit 0\n");
    fs.chmodSync(globalCli, 0o755);
    expect(fs.readFileSync(wrapperPath, "utf8")).toBe(wrapperTemplate("npm"));

    const result = spawnSync("bun", [path.resolve("packages/cli/src/index.ts"), "agent-manifest", "--json"], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, PATH: `${globalBin}${path.delimiter}${process.env.PATH ?? ""}` }
    });
    const parsed = JSON.parse(result.stdout);

    expect(result.status).toBe(0);
    expect(parsed.commandPrefix).toBe("bin/memory");
    expect(parsed.commands.find((command: { name: string }) => command.name === "context").examples[0]).toContain(
      "bin/memory"
    );
  });

  test("uses the global command when a repository wrapper is not a usable regular file", async () => {
    const repoRoot = makeGitRepo();
    const wrapperPath = path.join(repoRoot, "bin/memory");
    const globalHome = path.join(makeTempDirectory("agent-memory-unusable-wrapper-global-"), "home");
    await dispatch(["init", "--yes"], { cwd: repoRoot });
    fs.mkdirSync(wrapperPath, { recursive: true });

    const directoryResult = await runCliWithGlobalHome(repoRoot, globalHome);

    expect(directoryResult.exitCode).toBe(0);
    expect(JSON.parse(directoryResult.stdout).commandPrefix).toBe("agent-memory");

    fs.rmdirSync(wrapperPath);
    fs.writeFileSync(wrapperPath, "#!/usr/bin/env bash\nexec agent-memory \"$@\"\n");
    fs.chmodSync(wrapperPath, 0o640);

    const nonExecutableResult = await runCliWithGlobalHome(repoRoot, globalHome);

    expect(nonExecutableResult.exitCode).toBe(0);
    expect(JSON.parse(nonExecutableResult.stdout).commandPrefix).toBe("agent-memory");

    fs.chmodSync(wrapperPath, 0o750);
    const executableResult = await runCliWithGlobalHome(repoRoot, globalHome);

    expect(executableResult.exitCode).toBe(0);
    expect(JSON.parse(executableResult.stdout).commandPrefix).toBe("bin/memory");
  });

  test("renders command help for phase 10 commands", async () => {
    const installSkill = await dispatch(["help", "install-skill"]);
    const manifest = await dispatch(["help", "agent-manifest"]);

    expect(installSkill.exitCode).toBe(0);
    expect(installSkill.stdout).toContain("Install agent-specific");
    expect(installSkill.stdout).toContain("--kind migration");
    expect(installSkill.stdout).toContain("--refresh-legacy");
    expect(manifest.exitCode).toBe(0);
    expect(manifest.stdout).toContain("machine-readable");
  });
});

function makeGitRepo(): string {
  const repoRoot = makeTempDirectory("agent-memory-phase10-");
  const init = spawnSync("git", ["init"], { cwd: repoRoot, encoding: "utf8" });
  expect(init.status).toBe(0);
  return repoRoot;
}

function runCliWithGlobalHome(repoRoot: string, globalHome: string): { exitCode: number | null; stdout: string } {
  const result = spawnSync("bun", [path.resolve("packages/cli/src/index.ts"), "agent-manifest", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, AGENT_MEMORY_HOME: globalHome }
  });

  return { exitCode: result.status, stdout: result.stdout };
}

function rewriteGenericSkillPath(repoRoot: string, skillPath: string): void {
  const configPath = path.join(repoRoot, "agent-memory.config.yaml");
  const config = fs.readFileSync(configPath, "utf8");
  fs.writeFileSync(configPath, config.replace("    path: docs/agent-memory/AGENT_SKILL.md", `    path: ${skillPath}`));
}

function rewriteDatabasePath(repoRoot: string, databasePath: string): void {
  const configPath = path.join(repoRoot, "agent-memory.config.yaml");
  const config = fs.readFileSync(configPath, "utf8");
  fs.writeFileSync(configPath, config.replace("database_path: .agent-memory/memory.sqlite", `database_path: ${databasePath}`));
}

function writeWorkflowArtifact(repoRoot: string, relativePath: string, content: string): void {
  const target = path.join(repoRoot, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function quietStreams(onStderr: (chunk: string) => void) {
  return {
    stdout: { write: () => true },
    stderr: {
      write: (chunk: string) => {
        onStderr(chunk);
        return true;
      }
    }
  };
}

function withoutContentHash(content: string): string {
  return content.replace(/<!-- agent-memory:content-sha256 [0-9a-f]{64} -->\n$/, "");
}
