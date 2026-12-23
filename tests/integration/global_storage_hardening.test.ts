import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { showRegistryMemory } from "../../packages/core/src/registry_maintenance";

const projectRoot = path.resolve(".");
const cliPath = path.join(projectRoot, "packages/cli/src/index.ts");
const mockApp = path.join(projectRoot, "examples/mock-app");
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("global storage clone and move hardening", () => {
  test("isolates two active clones with the same memory key and never falls back to the other database", () => {
    const globalHome = makeTempPath("agent-memory-clone-home-");
    const firstRoot = makeGlobalRepo("agent-memory-first-clone-", "shared-clones");
    const secondRoot = makeGlobalRepo("agent-memory-second-clone-", "shared-clones");

    const firstCompile = runCli(firstRoot, globalHome, ["compile", "--json"]);
    const secondCompile = runCli(secondRoot, globalHome, ["compile", "--json"]);
    expect(firstCompile.status).toBe(0);
    expect(secondCompile.status).toBe(0);

    const firstDatabase = JSON.parse(firstCompile.stdout).databasePath as string;
    const secondDatabase = JSON.parse(secondCompile.stdout).databasePath as string;
    expect(firstDatabase).not.toBe(secondDatabase);
    expect(showRegistryMemory("shared-clones", { globalHome })).toMatchObject({
      active_checkout_count: 2,
      stale_checkout_count: 0,
      checkout_classification: "multiple_active"
    });

    fs.rmSync(secondDatabase);
    const missingRead = runCli(secondRoot, globalHome, ["query", "oauth"]);
    const firstRead = runCli(firstRoot, globalHome, ["query", "oauth"]);

    expect(missingRead.status).toBe(7);
    expect(missingRead.stderr).toContain("Compiled memory database not found");
    expect(missingRead.stderr).toContain("agent-memory compile");
    expect(missingRead.stderr).toContain("agent-memory sync");
    expect(firstRead.status).toBe(0);
    expect(fs.existsSync(firstDatabase)).toBe(true);
  });

  test("reads refuse a global home or database directory reached through a symlink", () => {
    const globalHome = makeTempPath("agent-memory-read-home-");
    const repoRoot = makeGlobalRepo("agent-memory-read-checks-", "read-checks");
    const compile = runCli(repoRoot, globalHome, ["compile", "--json"]);
    expect(compile.status).toBe(0);
    expect(runCli(repoRoot, globalHome, ["query", "oauth"]).status).toBe(0);

    const linkedHome = path.join(makeTempPath("agent-memory-read-link-"), "home");
    fs.symlinkSync(globalHome, linkedHome);
    const viaLinkedHome = runCli(repoRoot, linkedHome, ["query", "oauth"]);
    expect(viaLinkedHome.status).not.toBe(0);
    expect(viaLinkedHome.stderr).toContain("must be a real directory");

    const databaseDirectory = path.dirname(JSON.parse(compile.stdout).databasePath as string);
    const moved = `${databaseDirectory}-real`;
    fs.renameSync(databaseDirectory, moved);
    fs.symlinkSync(moved, databaseDirectory);
    const viaLinkedDirectory = runCli(repoRoot, globalHome, ["query", "oauth"]);
    expect(viaLinkedDirectory.status).not.toBe(0);
    expect(viaLinkedDirectory.stderr).toContain("symbolic-link component");
  });

  test("detects a moved checkout as one stale mapping plus a new checkout-specific cache", () => {
    const globalHome = makeTempPath("agent-memory-move-home-");
    const originalRoot = makeGlobalRepo("agent-memory-before-move-", "moved-memory");
    expect(runCli(originalRoot, globalHome, ["compile"]).status).toBe(0);

    const movedRoot = `${originalRoot}-moved`;
    temporaryRoots.push(movedRoot);
    fs.renameSync(originalRoot, movedRoot);

    const doctor = runCli(movedRoot, globalHome, ["doctor"]);
    expect(doctor.status).toBe(5);
    expect(doctor.stdout).toContain("Database does not exist");
    expect(doctor.stdout).toContain("agent-memory compile");
    expect(doctor.stdout).toContain("agent-memory sync");
    // Reads such as doctor do not register the moved checkout; only compile/sync write the registry.
    expect(showRegistryMemory("moved-memory", { globalHome })).toMatchObject({
      active_checkout_count: 0,
      stale_checkout_count: 1,
      checkout_classification: "stale_only"
    });

    expect(runCli(movedRoot, globalHome, ["sync"]).status).toBe(0);
    expect(showRegistryMemory("moved-memory", { globalHome })).toMatchObject({
      active_checkout_count: 1,
      stale_checkout_count: 1,
      checkout_classification: "mixed"
    });
    expect(runCli(movedRoot, globalHome, ["doctor"]).status).toBe(0);
  });

  test("read commands do not write the global registry", () => {
    const globalHome = makeTempPath("agent-memory-readonly-home-");
    const repoRoot = makeGlobalRepo("agent-memory-readonly-", "readonly-memory");
    expect(runCli(repoRoot, globalHome, ["compile"]).status).toBe(0);
    const registryPath = path.join(globalHome, "registry.json");
    const before = fs.readFileSync(registryPath, "utf8");
    const beforeMtime = fs.statSync(registryPath).mtimeMs;
    const lock = path.join(globalHome, "registry.lock");
    fs.writeFileSync(lock, "held by another process");

    for (const args of [
      ["query", "oauth"],
      ["context", "--task", "student oauth", "--format-version", "1"],
      ["context", "--task", "student oauth", "--format-version", "2", "--json"],
      ["doctor"]
    ]) {
      const read = runCli(repoRoot, globalHome, args);
      expect(read.status).toBe(0);
    }

    expect(fs.readFileSync(registryPath, "utf8")).toBe(before);
    expect(fs.statSync(registryPath).mtimeMs).toBe(beforeMtime);
    expect(fs.readFileSync(lock, "utf8")).toBe("held by another process");
  });

  test("reads do not create a missing global home or register a new checkout", () => {
    const globalHome = path.join(makeTempPath("agent-memory-parent-"), "home");
    const repoRoot = makeGlobalRepo("agent-memory-unregistered-", "unregistered");
    expect(runCli(repoRoot, globalHome, ["query", "oauth"]).status).toBe(7);
    expect(fs.existsSync(globalHome)).toBe(false);
  });

  test("reads reject orphaned, conflicting and misdirected mappings without repairing them", () => {
    const globalHome = makeTempPath("agent-memory-mapping-home-");
    const repoRoot = makeGlobalRepo("agent-memory-mapping-", "mapping");
    expect(runCli(repoRoot, globalHome, ["compile"]).status).toBe(0);
    const registryPath = path.join(globalHome, "registry.json");
    const original = fs.readFileSync(registryPath, "utf8");
    for (const problem of ["orphan", "identity", "root", "path"]) {
      const registry = JSON.parse(original);
      const memory = registry.memories.mapping;
      const fingerprint = Object.keys(memory.checkouts)[0];
      const checkout = memory.checkouts[fingerprint];
      if (problem === "orphan") delete memory.checkouts[fingerprint];
      if (problem === "identity") memory.repository_identity = "remote:github.com/example/other";
      if (problem === "root") checkout.repo_root = path.join(repoRoot, "missing");
      if (problem === "path") checkout.database_path = path.join(globalHome, "other.sqlite");
      const changed = JSON.stringify(registry);
      fs.writeFileSync(registryPath, changed);
      for (const args of [["query", "oauth"], ["context", "--task", "oauth", "--format-version", "2", "--json"]]) {
        const read = runCli(repoRoot, globalHome, args);
        expect(read.status).not.toBe(0);
        expect(read.stdout).not.toContain("auth.student_oauth.uid_is_tenant_scoped");
      }
      expect(fs.readFileSync(registryPath, "utf8")).toBe(changed);
    }
  });

  test("reads reject a different registered config path until compilation repairs it", () => {
    const globalHome = makeTempPath("agent-memory-config-home-");
    const repoRoot = makeGlobalRepo("agent-memory-config-", "mapping");
    expect(runCli(repoRoot, globalHome, ["compile"]).status).toBe(0);
    const registryPath = path.join(globalHome, "registry.json");
    const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
    const checkouts = registry.memories.mapping.checkouts;
    const alternate = path.join(repoRoot, "alternate.yaml");
    checkouts[Object.keys(checkouts)[0]].config_path = alternate;
    const changed = JSON.stringify(registry);
    fs.writeFileSync(registryPath, changed);
    expect(showRegistryMemory("mapping", { globalHome }).checkout_classification).toBe("stale_only");
    for (const args of [["doctor"], ["query", "oauth"], ["context", "--task", "oauth", "--format-version", "2"]]) {
      const result = runCli(repoRoot, globalHome, args);
      expect(result.status).not.toBe(0);
      const diagnostic = result.stderr + result.stdout;
      expect(diagnostic).toContain("config path mismatch");
      expect(diagnostic).toContain("agent-memory compile");
      expect(fs.readFileSync(registryPath, "utf8")).toBe(changed);
    }
    fs.copyFileSync(path.join(repoRoot, "agent-memory.config.yaml"), alternate);
    expect(runCli(repoRoot, globalHome, ["query", "oauth"]).stderr).toContain("config path mismatch");
    expect(runCli(repoRoot, globalHome, ["compile"]).status).toBe(0);
    expect(runCli(repoRoot, globalHome, ["query", "oauth"]).status).toBe(0);
  });

  test.skipIf(typeof process.getuid !== "function")("reads require private SQLite files including sidecars", () => {
    const globalHome = makeTempPath("agent-memory-permissions-home-");
    const repoRoot = makeGlobalRepo("agent-memory-permissions-", "permissions");
    const compile = runCli(repoRoot, globalHome, ["compile", "--json"]);
    expect(compile.status).toBe(0);
    const database = JSON.parse(compile.stdout).databasePath;
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const file = database + suffix;
      if (suffix) fs.writeFileSync(file, "");
      fs.chmodSync(file, 0o644);
      const read = runCli(repoRoot, globalHome, ["query", "oauth"]);
      expect(read.status).not.toBe(0);
      expect(read.stderr).toContain("database artifact permissions are too broad");
      expect(fs.statSync(file).mode & 0o777).toBe(0o644);
      if (suffix) fs.unlinkSync(file);
      else fs.chmodSync(file, 0o600);
    }
  });

  test("reports global config hash, git commit, and file freshness without treating them as identity failures", () => {
    const globalHome = makeTempPath("agent-memory-freshness-home-");
    const repoRoot = makeGlobalRepo("agent-memory-global-freshness-", "freshness-memory");
    expect(runCli(repoRoot, globalHome, ["compile"]).status).toBe(0);

    const configPath = path.join(repoRoot, "agent-memory.config.yaml");
    fs.appendFileSync(configPath, "\n# changed after compile\n");
    const changedConfig = runCli(repoRoot, globalHome, ["doctor"]);
    expect(changedConfig.status).toBe(5);
    expect(changedConfig.stdout).toContain("config_hash");
    expect(changedConfig.stdout).toContain("does not match current config");
    expect(changedConfig.stderr).not.toContain("provenance does not match");

    const rejectedRead = runCli(repoRoot, globalHome, ["query", "oauth"]);
    expect(rejectedRead.status).not.toBe(0);
    expect(rejectedRead.stderr).toContain("Global database provenance does not match the current checkout");

    expect(runCli(repoRoot, globalHome, ["sync"]).status).toBe(0);
    const claimPath = path.join(repoRoot, "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md");
    const future = new Date(Date.now() + 10_000);
    fs.utimesSync(claimPath, future, future);
    const staleFiles = runCli(repoRoot, globalHome, ["doctor"]);
    expect(staleFiles.status).toBe(5);
    expect(staleFiles.stdout).toContain("freshness");
    expect(staleFiles.stdout).toContain("older than one or more canonical memory files");

    git(repoRoot, ["add", "."]);
    git(repoRoot, ["-c", "user.name=Agent Memory Test", "-c", "user.email=test@example.test", "commit", "-m", "Change memory"]);
    const changedCommit = runCli(repoRoot, globalHome, ["doctor"]);
    expect(changedCommit.status).toBe(5);
    expect(changedCommit.stdout).toContain("git_commit");
    expect(changedCommit.stdout).toContain("current commit");
  });
});

function makeGlobalRepo(prefix: string, memoryKey: string): string {
  const repoRoot = makeTempPath(prefix);
  fs.cpSync(mockApp, repoRoot, { recursive: true });
  const configPath = path.join(repoRoot, "agent-memory.config.yaml");
  fs.writeFileSync(
    configPath,
    fs.readFileSync(configPath, "utf8").replace(
      "version: 1",
      `version: 2\nmemory_key: ${memoryKey}\ndatabase_scope: global`
    )
  );
  git(repoRoot, ["init"]);
  git(repoRoot, ["remote", "add", "origin", "https://github.com/example/shared-memory.git"]);
  git(repoRoot, ["add", "."]);
  git(repoRoot, ["-c", "user.name=Agent Memory Test", "-c", "user.email=test@example.test", "commit", "-m", "Initial"]);
  return repoRoot;
}

function runCli(cwd: string, globalHome: string, args: string[]) {
  return spawnSync("bun", [cliPath, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, AGENT_MEMORY_HOME: globalHome }
  });
}

function git(cwd: string, args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  expect(result.status).toBe(0);
}

function makeTempPath(prefix: string): string {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryRoots.push(target);
  return target;
}
