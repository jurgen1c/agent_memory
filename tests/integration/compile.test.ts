import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { dispatch, runCli } from "../../packages/cli/src/router";
import { useTemporaryDirectories } from "./temporary_directories";

const makeTempDirectory = useTemporaryDirectories();

const repoRoot = path.resolve(".");
const mockApp = path.join(repoRoot, "examples/mock-app");
const invalidFixture = path.join(repoRoot, "tests/fixtures/invalid_repo");

describe("compile command", () => {
  test("compiles canonical memory into repo-local SQLite", async () => {
    const cwd = copyFixture(mockApp);
    const result = await dispatch(["compile"], { cwd });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Agent Memory compiled.");
    expect(result.stdout).toContain("Claims: 2");
    expect(result.stdout).toContain("Explicit relations: 1");
    expect(result.stdout).toContain("FTS rows: 2");

    const databasePath = path.join(cwd, ".agent-memory/memory.sqlite");
    expect(fs.existsSync(databasePath)).toBe(true);

    const database = new Database(databasePath, { readonly: true });

    try {
      expect(count(database, "claims")).toBe(2);
      expect(count(database, "claim_relations")).toBeGreaterThanOrEqual(1);
      expect(count(database, "indexes")).toBe(1);
      expect(count(database, "recipes")).toBe(1);
      expect(count(database, "recipe_claims")).toBe(2);
      expect(count(database, "claims_fts")).toBe(2);
      expect(count(database, "recipes_fts")).toBe(1);

      const explicitRelation = database
        .query("SELECT source_claim_id, target_claim_id, relation, origin FROM claim_relations WHERE origin = 'explicit'")
        .get() as { source_claim_id: string; target_claim_id: string; relation: string; origin: string };

      expect(explicitRelation).toEqual({
        source_claim_id: "auth.student_oauth.uid_is_tenant_scoped",
        target_claim_id: "tenancy.current_tenant.required_for_student_auth",
        relation: "requires",
        origin: "explicit"
      });

      const ftsMatch = database.query("SELECT id FROM claims_fts WHERE claims_fts MATCH 'oauth' ORDER BY id").all() as Array<{ id: string }>;
      expect(ftsMatch.map((row) => row.id)).toContain("auth.student_oauth.uid_is_tenant_scoped");

      const metadata = database.query("SELECT value FROM compile_metadata WHERE key = 'schema_version'").get() as { value: string };
      expect(metadata.value).toBe("2");
    } finally {
      database.close();
    }
  });

  test("supports JSON output and custom database path", async () => {
    const cwd = copyFixture(mockApp);
    const result = await dispatch(["compile", "--json", "--db", "tmp/custom-memory.sqlite"], { cwd });

    expect(result.exitCode).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.counts.claims).toBe(2);
    expect(parsed.counts.plans).toBe(0);
    expect(parsed.counts.profiles).toBe(0);
    expect(parsed.databasePath).toBe(path.join(cwd, "tmp/custom-memory.sqlite"));
    expect(fs.existsSync(path.join(cwd, "tmp/custom-memory.sqlite"))).toBe(true);
  });

  test("creates global database artifacts with user-only permissions", async () => {
    if (typeof process.getuid !== "function") return;

    const cwd = copyFixture(mockApp);
    const globalHome = path.join(makeTempDirectory("agent-memory-private-db-"), "home");
    const configPath = path.join(cwd, "agent-memory.config.yaml");
    const config = fs.readFileSync(configPath, "utf8")
      .replace("version: 1", "version: 2\nmemory_key: private-database\ndatabase_scope: global");
    fs.writeFileSync(configPath, config);
    const previousHome = process.env.AGENT_MEMORY_HOME;
    const previousUmask = process.umask(0o022);

    try {
      process.env.AGENT_MEMORY_HOME = globalHome;
      const result = await dispatch(["compile", "--json"], { cwd });
      const databasePath = JSON.parse(result.stdout).databasePath as string;

      expect(fs.statSync(databasePath).mode & 0o777).toBe(0o600);

      const database = new Database(databasePath);
      try {
        database.exec("BEGIN IMMEDIATE");
        database.exec("CREATE TABLE private_mode_probe (id INTEGER)");
        const journalPath = `${databasePath}-journal`;
        expect(fs.existsSync(journalPath)).toBe(true);
        expect(fs.statSync(journalPath).mode & 0o777).toBe(0o600);
        database.exec("ROLLBACK");
      } finally {
        database.close();
      }
    } finally {
      process.umask(previousUmask);
      if (previousHome === undefined) {
        delete process.env.AGENT_MEMORY_HOME;
      } else {
        process.env.AGENT_MEMORY_HOME = previousHome;
      }
    }
  });

  test("compiles plan templates, profile traits, and workflow FTS rows", async () => {
    const cwd = copyFixture(mockApp);
    writeProfile(cwd, "docs/agent-memory/profiles/review/security_sensitive.yaml", {
      id: "profile_trait.review.security_sensitive",
      snippet: "Treat OAuth implementation as security sensitive and verify tenant boundaries."
    });
    writePlan(cwd, "docs/agent-memory/plans/auth/oauth_change.yaml", {
      id: "plan_template.auth.oauth_change",
      stageId: "inspect_current_contract",
      profileTrait: "profile_trait.review.security_sensitive"
    });

    const result = await dispatch(["compile", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);
    const database = new Database(path.join(cwd, ".agent-memory/memory.sqlite"), { readonly: true });

    try {
      expect(result.exitCode).toBe(0);
      expect(parsed.counts.plans).toBe(1);
      expect(parsed.counts.planStages).toBe(1);
      expect(parsed.counts.profiles).toBe(1);
      expect(parsed.counts.recipeFtsRows).toBe(1);
      expect(parsed.counts.planFtsRows).toBe(1);
      expect(parsed.counts.profileFtsRows).toBe(1);
      expect(count(database, "plan_templates")).toBe(1);
      expect(count(database, "plan_stages")).toBe(1);
      expect(count(database, "profile_traits")).toBe(1);

      const stage = database.query("SELECT plan_id, stage_id, title, sequence FROM plan_stages").get() as {
        plan_id: string;
        stage_id: string;
        title: string;
        sequence: number;
      };
      expect(stage).toEqual({
        plan_id: "plan_template.auth.oauth_change",
        stage_id: "inspect_current_contract",
        title: "Inspect current contract",
        sequence: 0
      });

      const planMatch = database.query("SELECT id FROM plan_templates_fts WHERE plan_templates_fts MATCH 'callback'").get() as { id: string };
      const profileMatch = database.query("SELECT id FROM profile_traits_fts WHERE profile_traits_fts MATCH 'security'").get() as { id: string };
      const recipeMatch = database.query("SELECT id FROM recipes_fts WHERE recipes_fts MATCH 'overlapping'").get() as { id: string };

      expect(planMatch.id).toBe("plan_template.auth.oauth_change");
      expect(profileMatch.id).toBe("profile_trait.review.security_sensitive");
      expect(recipeMatch.id).toBe("recipe.auth.modify_student_oauth");
    } finally {
      database.close();
    }
  });

  test("does not compile generated plan runs under .agent-memory", async () => {
    const cwd = copyFixture(mockApp);
    fs.mkdirSync(path.join(cwd, ".agent-memory/plans"), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, ".agent-memory/plans/plan_run.20260702.local.yaml"),
      `id: plan_run.20260702.local
task: Local generated state
status: active
current_stage: inspect
stages:
  - id: inspect
    status: active
`
    );

    const result = await dispatch(["compile", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.counts.plans).toBe(0);
    expect(parsed.counts.planStages).toBe(0);
  });

  test("rebuilds deterministically without duplicating rows", async () => {
    const cwd = copyFixture(mockApp);
    const databaseDir = path.join(cwd, ".agent-memory");
    await dispatch(["compile"], { cwd });
    const firstCounts = readCounts(path.join(cwd, ".agent-memory/memory.sqlite"));

    await dispatch(["compile"], { cwd });
    const secondCounts = readCounts(path.join(cwd, ".agent-memory/memory.sqlite"));

    expect(secondCounts).toEqual(firstCounts);
    expect(fs.readdirSync(databaseDir).filter((entry) => entry.includes(".memory.sqlite.") && (entry.endsWith(".tmp") || entry.endsWith(".bak")))).toEqual([]);
  });

  test("cleans temporary sidecar files after successful replacement", async () => {
    const cwd = copyFixture(mockApp);
    const databaseDir = path.join(cwd, ".agent-memory");
    const originalRenameSync = fs.renameSync;

    fs.renameSync = ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
      if (typeof oldPath === "string" && oldPath.includes(".memory.sqlite.") && oldPath.endsWith(".tmp")) {
        for (const suffix of ["-journal", "-wal", "-shm"]) {
          fs.writeFileSync(`${oldPath}${suffix}`, "temporary sidecar");
        }
      }

      originalRenameSync(oldPath, newPath);
    }) as typeof fs.renameSync;

    try {
      await dispatch(["compile"], { cwd });
    } finally {
      fs.renameSync = originalRenameSync;
    }

    expect(fs.readdirSync(databaseDir).filter((entry) => entry.includes(".memory.sqlite.") && entry.includes(".tmp"))).toEqual([]);
  });

  test("cleans stale sidecar files from the original database path before replacement", async () => {
    const cwd = copyFixture(mockApp);
    const databasePath = path.join(cwd, ".agent-memory/memory.sqlite");
    await dispatch(["compile"], { cwd });

    for (const suffix of ["-journal", "-wal", "-shm"]) {
      fs.writeFileSync(`${databasePath}${suffix}`, "stale sidecar");
    }

    await dispatch(["compile"], { cwd });

    for (const suffix of ["-journal", "-wal", "-shm"]) {
      expect(fs.existsSync(`${databasePath}${suffix}`)).toBe(false);
    }
    expect(readCounts(databasePath).claims).toBe(2);
  });

  test("keeps the previous database when a rebuild is rejected", async () => {
    const cwd = copyFixture(mockApp);
    const databasePath = path.join(cwd, ".agent-memory/memory.sqlite");
    await dispatch(["compile"], { cwd });
    const firstCounts = readCounts(databasePath);
    const claimPath = path.join(cwd, "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md");
    fs.writeFileSync(claimPath, fs.readFileSync(claimPath, "utf8").replace("type: fact", "type: not_a_type"));

    const exitCode = await runCli(
      ["compile"],
      {
        stdout: { write: () => true },
        stderr: { write: () => true }
      },
      { cwd }
    );

    expect(exitCode).toBe(4);
    expect(fs.existsSync(databasePath)).toBe(true);
    expect(readCounts(databasePath)).toEqual(firstCounts);
  });

  test("compiles with warnings when claims reference files that no longer exist", async () => {
    const cwd = copyFixture(mockApp);
    fs.renameSync(path.join(cwd, "src/tenant.js"), path.join(cwd, "src/tenancy.js"));

    const compiled = await dispatch(["compile"], { cwd });
    expect(compiled.exitCode).toBe(0);
    expect(compiled.stdout).toContain("Agent Memory compiled.");
    expect(compiled.stdout).toContain("Warnings: 2 referenced files no longer exist.");
    expect(compiled.stdout).toContain("Referenced source file does not exist: src/tenant.js");
    expect(JSON.parse((await dispatch(["compile", "--json"], { cwd })).stdout).warnings).toHaveLength(2);

    // validate stays strict so the drift gets fixed.
    expect((await dispatch(["validate"], { cwd })).exitCode).toBe(2);

    const doctor = await dispatch(["doctor"], { cwd });
    expect(doctor.stdout).toContain("[WARN] source_files: 2 claims reference 1 files that no longer exist: src/tenant.js.");

    const v1 = await dispatch(["context", "--task", "student oauth", "--format-version", "1", "--json"], { cwd });
    expect(JSON.parse(v1.stdout).matchedClaims.length).toBeGreaterThan(0);

    const v2 = JSON.parse((await dispatch(["context", "--task", "student oauth", "--format-version", "2", "--json"], { cwd })).stdout);
    expect(v2.error).toBeUndefined();
    expect(v2.warnings).toContain("SOURCE_FILES_MISSING");
    const freshness = Object.fromEntries(v2.claims.map((claim: { id: string; cacheFreshness: string }) => [claim.id, claim.cacheFreshness]));
    expect(freshness["tenancy.current_tenant.required_for_student_auth"]).toBe("source_missing");

    const sync = await dispatch(["sync"], { cwd });
    expect(sync.stdout).toContain("Missing referenced files (2)");
    expect(sync.stdout).toContain("- claims/tenancy/current_tenant_required_for_student_auth.md: Referenced source file does not exist: src/tenant.js");
    expect(sync.stdout).toContain("- source_files: 2 claims reference 1 files that no longer exist: src/tenant.js.");
  });

  test("deprecating the claims that reference a removed file clears the drift", async () => {
    const cwd = copyFixture(mockApp);
    fs.rmSync(path.join(cwd, "src/tenant.js"));
    for (const claimFile of ["tenancy/current_tenant_required_for_student_auth.md", "auth/student_oauth_uid_is_tenant_scoped.md"]) {
      const file = path.join(cwd, "docs/agent-memory/claims", claimFile);
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^status: current$/m, "status: deprecated"));
    }
    // The recipe that requires them is retired with them.
    const recipe = path.join(cwd, "docs/agent-memory/recipes/auth/modify_student_oauth.yaml");
    fs.writeFileSync(recipe, fs.readFileSync(recipe, "utf8").replace(/^status: current$/m, "status: deprecated"));

    expect((await dispatch(["validate"], { cwd })).exitCode).toBe(0);
    const compiled = await dispatch(["compile"], { cwd });
    expect(compiled.exitCode).toBe(0);
    expect(compiled.stdout).not.toContain("Warnings:");
    expect((await dispatch(["doctor"], { cwd })).stdout).toContain("[OK] source_files");

    const v2 = JSON.parse((await dispatch(["show", "tenancy.current_tenant.required_for_student_auth", "--format-version", "2", "--json"], { cwd })).stdout);
    expect(v2.error).toBeUndefined();
    expect(v2.warnings ?? []).not.toContain("SOURCE_FILES_MISSING");
  });

  test.each([
    ["source_files", " private/demo.js"],
    ["related_files", "src/auth.js "]
  ])("rejects ambiguous whitespace in %s before compilation", async (field, reference) => {
    const cwd = copyFixture(mockApp);
    fs.appendFileSync(path.join(cwd, "agent-memory.config.yaml"), "\nclaim_sources:\n  allow: []\n  deny: [private/**]\n");
    const file = path.join(cwd, "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(`${field}:`, `${field}:\n  - "${reference}"`));
    expect((await dispatch(["validate"], { cwd })).stdout).toContain(`claim.${field}.whitespace`);
    await expect(dispatch(["compile"], { cwd })).rejects.toThrow("Memory validation failed");
  });

  test("v2 checks the exact normalized file paths it would suggest", async () => {
    const cwd = copyFixture(mockApp);
    fs.appendFileSync(path.join(cwd, "agent-memory.config.yaml"), "\nclaim_sources:\n  allow: []\n  deny: [private/**]\n");
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);
    const db = new Database(path.join(cwd, ".agent-memory/memory.sqlite"));
    try {
      db.run("UPDATE claims SET metadata_json = json_set(metadata_json, '$.related_files[0]', ' private/demo.js') WHERE system = 'auth'");
    } finally {
      db.close();
    }
    const result = await dispatch(["context", "--task", "student oauth", "--format-version", "2", "--json"], { cwd });
    expect(JSON.parse(result.stdout).error?.code).toBe("VALIDATION_FAILED");
  });

  test("v2 reads refuse a source symlink retargeted to a path claim_sources denies", async () => {
    const cwd = copyFixture(mockApp);
    const configPath = path.join(cwd, "agent-memory.config.yaml");
    fs.writeFileSync(configPath, `${fs.readFileSync(configPath, "utf8")}\nclaim_sources:\n  allow: []\n  deny:\n    - secrets/**\n`);
    fs.mkdirSync(path.join(cwd, "secrets"));
    fs.writeFileSync(path.join(cwd, "secrets/key.js"), "secret\n");
    fs.renameSync(path.join(cwd, "src/tenant.js"), path.join(cwd, "src/tenant_impl.js"));
    fs.symlinkSync("tenant_impl.js", path.join(cwd, "src/tenant.js"));
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);
    expect(JSON.parse((await dispatch(["context", "--task", "student oauth", "--format-version", "2", "--json"], { cwd })).stdout).error).toBeUndefined();

    fs.rmSync(path.join(cwd, "src/tenant.js"));
    fs.symlinkSync("../secrets/key.js", path.join(cwd, "src/tenant.js"));
    const v2 = JSON.parse((await dispatch(["context", "--task", "student oauth", "--format-version", "2", "--json"], { cwd })).stdout);
    expect(v2.error?.code).toBe("VALIDATION_FAILED");
    const doctor = await dispatch(["doctor"], { cwd });
    expect(doctor.exitCode).toBe(5);
    expect(doctor.stdout).toContain("[WARN] source_files");
    expect(doctor.stdout).toContain("claim_sources does not allow: src/tenant.js");
    expect(doctor.stdout).not.toContain("[OK] source_files");
  });

  test("v2 reads reject missing files under a newly denied directory symlink", async () => {
    const cwd = copyFixture(mockApp);
    fs.appendFileSync(path.join(cwd, "agent-memory.config.yaml"), "\nclaim_sources:\n  allow: []\n  deny: [secrets/**]\n");
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);
    fs.renameSync(path.join(cwd, "src"), path.join(cwd, "original-src"));
    fs.mkdirSync(path.join(cwd, "secrets"));
    fs.symlinkSync("secrets", path.join(cwd, "src"), "dir");

    expect((await dispatch(["validate"], { cwd })).stdout).toContain("claim.source_files.denied");
    const v2 = await dispatch(["context", "--task", "student oauth", "--format-version", "2", "--json"], { cwd });
    expect(JSON.parse(v2.stdout).error?.code).toBe("VALIDATION_FAILED");
    expect((await dispatch(["doctor"], { cwd })).stdout).toContain("claim_sources does not allow: src/auth.js, src/tenant.js");
  });

  test.each(["index.watched_files", "plan.stage.source_files"])("v2 rechecks %s for escapes after compilation", async (field) => {
    const cwd = copyFixture(mockApp);
    const memory = path.join(cwd, "docs/agent-memory");
    if (field === "index.watched_files") {
      const index = path.join(memory, "indexes/auth.yaml");
      fs.writeFileSync(index, fs.readFileSync(index, "utf8").replace("watched_files:", "watched_files:\n  - watched/input.js"));
    } else {
      fs.mkdirSync(path.join(memory, "plans"), { recursive: true });
      fs.writeFileSync(path.join(memory, "plans/auth.yaml"), `id: plan_template.auth.review
title: Review inputs
system: auth
status: current
stages:
  - id: inspect
    title: Inspect inputs
    goal: Check the watched input.
    source_files: [watched/input.js]
`);
    }
    fs.mkdirSync(path.join(cwd, "watched"));
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);
    const args = ["context", "--changed-files", "watched/input.js", "--format-version", "2", "--json"];
    // Index and stage paths are allowed to be absent as long as they stay inside the checkout.
    expect(JSON.parse((await dispatch(args, { cwd })).stdout).error).toBeUndefined();
    fs.renameSync(path.join(cwd, "watched"), path.join(cwd, "original-watched"));
    const outside = makeTempDirectory("agent-memory-outside-watch-");
    fs.symlinkSync(outside, path.join(cwd, "watched"), "dir");
    expect((await dispatch(["validate"], { cwd })).stdout).toContain(`${field}.outside_repo`);
    expect(JSON.parse((await dispatch(args, { cwd })).stdout).error?.code).toBe("VALIDATION_FAILED");
  });

  test.each([["outside", "deprecated"], ["denied", "rejected"]])("retired claims keep %s paths only in historical metadata for %s claims", async (target, status) => {
    const cwd = copyFixture(mockApp);
    fs.appendFileSync(path.join(cwd, "agent-memory.config.yaml"), "\nclaim_sources:\n  allow: []\n  deny: [private/**]\n");
    // Remove the independent index watch so only retired claims reference this path.
    const index = path.join(cwd, "docs/agent-memory/indexes/auth.yaml");
    fs.writeFileSync(index, fs.readFileSync(index, "utf8").replace("  - src/tenant.js\n", ""));
    for (const claimFile of ["tenancy/current_tenant_required_for_student_auth.md", "auth/student_oauth_uid_is_tenant_scoped.md"]) {
      const file = path.join(cwd, "docs/agent-memory/claims", claimFile);
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^status: current$/m, `status: ${status}`));
    }
    const recipe = path.join(cwd, "docs/agent-memory/recipes/auth/modify_student_oauth.yaml");
    fs.writeFileSync(recipe, fs.readFileSync(recipe, "utf8").replace(/^status: current$/m, "status: deprecated"));
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);

    const destination = target === "outside" ? makeTempDirectory("agent-memory-outside-") : path.join(cwd, "private");
    fs.mkdirSync(destination, { recursive: true });
    fs.writeFileSync(path.join(destination, "secret.js"), "secret\n");
    fs.rmSync(path.join(cwd, "src/tenant.js"));
    fs.symlinkSync(path.join(destination, "secret.js"), path.join(cwd, "src/tenant.js"));

    const v2 = JSON.parse((await dispatch(["show", "tenancy.current_tenant.required_for_student_auth", "--format-version", "2", "--json"], { cwd })).stdout);
    expect(v2.error).toBeUndefined();
    expect(v2.claims[0].metadata.source_files).toEqual(["src/tenant.js"]);
    expect(v2.claims[0].associations.files).toEqual([]);
    const query = JSON.parse((await dispatch(["query", "--status", status, "--format-version", "2", "--json"], { cwd })).stdout);
    expect(query.claims).toHaveLength(2);
    expect(query.files.map((file: { value: string }) => file.value)).toEqual(["src/auth.js"]);
    for (const claim of query.claims) expect(claim.associations.relatedFiles).not.toContain("src/tenant.js");
  });

  test("replacing a source directory with a file is recoverable source drift", async () => {
    const cwd = copyFixture(mockApp);
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);
    fs.renameSync(path.join(cwd, "src"), path.join(cwd, "original-src"));
    fs.writeFileSync(path.join(cwd, "src"), "replacement");
    const validation = await dispatch(["validate"], { cwd });
    expect(validation.stdout).toContain("claim.source_files.missing");
    expect(validation.stdout).not.toContain("outside_repo");
    const result = await dispatch(["context", "--task", "student oauth", "--format-version", "2", "--json"], { cwd });
    expect(JSON.parse(result.stdout).warnings).toContain("SOURCE_FILES_MISSING");
    const compiled = await dispatch(["compile"], { cwd });
    expect(compiled.exitCode).toBe(0);
    expect(compiled.stdout).toContain("Referenced source file does not exist: src/auth.js");
  });

  test("dangling source links outside the checkout block validation, compilation and cached reads", async () => {
    const cwd = copyFixture(mockApp);
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);
    const file = path.join(cwd, "src/auth.js");
    const outside = makeTempDirectory("agent-memory-outside-");
    fs.unlinkSync(file);
    fs.symlinkSync(path.relative(path.dirname(file), path.join(outside, "missing.js")), file);
    const validation = await dispatch(["validate"], { cwd });
    expect(validation.stdout).toContain("claim.source_files.outside_repo");
    expect(validation.stdout).toContain("index.watched_files.outside_repo");
    await expect(dispatch(["compile"], { cwd })).rejects.toThrow("Memory validation failed");
    const result = await dispatch(["context", "--task", "student oauth", "--format-version", "2", "--json"], { cwd });
    expect(JSON.parse(result.stdout).error?.code).toBe("VALIDATION_FAILED");
    expect((await dispatch(["doctor"], { cwd })).stdout).toContain("files that resolve outside the repository: src/auth.js");
  });

  test("v2 rechecks verification IDs when the checkout's Git object format changes", async () => {
    const cwd = copyFixture(mockApp);
    const init = (format: string) => spawnSync("git", ["init", "--quiet", `--object-format=${format}`], { cwd });
    expect(init("sha1").status).toBe(0);
    const file = path.join(cwd, "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("last_verified_commit: null", `last_verified_commit: ${"a".repeat(40)}`));
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);
    const show = ["show", "auth.student_oauth.uid_is_tenant_scoped", "--format-version", "2", "--json"];
    expect((await dispatch(show, { cwd })).exitCode).toBe(0);
    fs.renameSync(path.join(cwd, ".git"), path.join(cwd, "sha1-backup"));
    expect(init("sha256").status).toBe(0);
    expect((await dispatch(["validate"], { cwd })).stdout).toContain("claim.last_verified_commit.invalid");
    expect(JSON.parse((await dispatch(show, { cwd })).stdout).error?.code).toBe("VALIDATION_FAILED");
  });

  test("v2 reads refuse a source file swapped for a symlink that leaves the repository", async () => {
    const cwd = copyFixture(mockApp);
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);
    const outside = makeTempDirectory("agent-memory-outside-");
    fs.writeFileSync(path.join(outside, "secret.js"), "secret\n");
    fs.rmSync(path.join(cwd, "src/tenant.js"));
    fs.symlinkSync(path.join(outside, "secret.js"), path.join(cwd, "src/tenant.js"));

    const v2 = JSON.parse((await dispatch(["context", "--task", "student oauth", "--format-version", "2", "--json"], { cwd })).stdout);
    expect(v2.error?.code).toBe("VALIDATION_FAILED");
    expect((await dispatch(["doctor"], { cwd })).stdout).toContain("files that resolve outside the repository: src/tenant.js");
  });

  test("indexes per-claim and reverse lookups", async () => {
    const cwd = copyFixture(mockApp);
    await dispatch(["compile"], { cwd });
    const database = new Database(path.join(cwd, ".agent-memory/memory.sqlite"), { readonly: true });

    try {
      const indexes = database.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
      expect(indexes).toEqual(expect.arrayContaining([
        "claim_files_claim",
        "claim_files_path",
        "claim_relations_target",
        "claim_routes_claim",
        "claim_symbols_claim",
        "claim_tags_claim",
        "recipe_claims_claim",
        "recipe_claims_recipe"
      ]));
      const plan = database.query<{ detail: string }, [string]>("EXPLAIN QUERY PLAN SELECT path FROM claim_files WHERE claim_id = ?").all("x");
      expect(plan.map((row) => row.detail).join(" ")).toContain("claim_files_claim");
    } finally {
      database.close();
    }
  });

  test("cleans temporary databases when replacement fails", async () => {
    const cwd = copyFixture(mockApp);
    const blockedPath = path.join(cwd, "tmp/blocked.sqlite");
    fs.mkdirSync(blockedPath, { recursive: true });

    const exitCode = await runCli(
      ["compile", "--db", "tmp/blocked.sqlite"],
      {
        stdout: { write: () => true },
        stderr: { write: () => true }
      },
      { cwd }
    );

    expect(exitCode).toBe(1);
    expect(fs.readdirSync(path.join(cwd, "tmp")).filter((entry) => entry.includes(".blocked.sqlite.") && entry.endsWith(".tmp"))).toEqual([]);
  });

  test("refuses to compile invalid memory", async () => {
    const cwd = copyFixture(invalidFixture);
    let stderr = "";
    const exitCode = await runCli(
      ["compile"],
      {
        stdout: { write: () => true },
        stderr: {
          write: (chunk: string) => {
            stderr += chunk;
            return true;
          }
        }
      },
      { cwd }
    );

    expect(exitCode).toBe(4);
    expect(stderr).toContain("Memory validation failed");
    expect(fs.existsSync(path.join(cwd, ".agent-memory/memory.sqlite"))).toBe(false);
  });
});

function copyFixture(source: string): string {
  const target = makeTempDirectory("agent-memory-compile-");
  fs.cpSync(source, target, { recursive: true });
  return target;
}

function count(database: Database, table: string): number {
  return (database.query(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
}

function readCounts(databasePath: string): Record<string, number> {
  const database = new Database(databasePath, { readonly: true });

  try {
    return {
      claims: count(database, "claims"),
      claim_relations: count(database, "claim_relations"),
      indexes: count(database, "indexes"),
      recipes: count(database, "recipes"),
      recipe_claims: count(database, "recipe_claims"),
      claims_fts: count(database, "claims_fts"),
      recipes_fts: count(database, "recipes_fts"),
      plan_templates: count(database, "plan_templates"),
      plan_stages: count(database, "plan_stages"),
      plan_templates_fts: count(database, "plan_templates_fts"),
      profile_traits: count(database, "profile_traits"),
      profile_traits_fts: count(database, "profile_traits_fts")
    };
  } finally {
    database.close();
  }
}

function writePlan(
  cwd: string,
  relativePath: string,
  options: {
    id: string;
    stageId: string;
    profileTrait: string;
  }
): void {
  const planPath = path.join(cwd, relativePath);
  fs.mkdirSync(path.dirname(planPath), { recursive: true });
  fs.writeFileSync(
    planPath,
    `id: ${options.id}
title: OAuth provider behavior change
system: auth
status: current
intent_triggers:
  - change student oauth provider
recipes:
  - recipe.auth.modify_student_oauth
stages:
  - id: ${options.stageId}
    title: Inspect current contract
    goal: Identify provider callback behavior and tenant boundaries.
    claim_refs:
      - auth.student_oauth.uid_is_tenant_scoped
    recipe_refs:
      - recipe.auth.modify_student_oauth
    profile_traits:
      - ${options.profileTrait}
    source_files:
      - src/auth.js
    verification:
      - bun test
`
  );
}

function writeProfile(
  cwd: string,
  relativePath: string,
  options: {
    id: string;
    snippet: string;
  }
): void {
  const profilePath = path.join(cwd, relativePath);
  fs.mkdirSync(path.dirname(profilePath), { recursive: true });
  fs.writeFileSync(
    profilePath,
    `id: ${options.id}
title: Security sensitive review
status: current
category: risk_lens
priority: high
applies_when:
  systems:
    - auth
snippet: ${JSON.stringify(options.snippet)}
`
  );
}
